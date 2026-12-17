import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { beforeEach, expect, it, vi } from 'vitest'
import type { Canvas, Frame } from '../shared/types'

const mocks = vi.hoisted(() => ({ renderFrame: vi.fn() }))
/* access reads from the server's memory: there is no database here */
vi.mock('../server/accessReads.ts', () => import('./memoryAccess.ts'))
vi.mock('../server/screenshot.ts', () => ({ renderFrame: mocks.renderFrame }))
/* the canvas has no tasks to read */
vi.mock('../server/db/persist.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../server/db/persist.ts')>()),
  readTasks: async () => ({ tasks: [], feedback: [] }),
}))

import { buildMcpServer } from '../server/mcp.ts'
import { LayerNotFoundError } from '../server/layerExport.ts'
import { cachedCapture, getImage } from '../server/previews.ts'
import { bumpStyle, tokenDependency } from '../server/styleVersion.ts'
import { store } from '../server/store.ts'

const ownerId = 'test-owner-id'
const canvasId = 'shot-canvas'
let frame: Frame

beforeEach(() => {
  frame = {
    id: crypto.randomUUID(),
    pageId: `${canvasId}:page1`,
    canvasId,
    name: 'Hero',
    x: 0,
    y: 0,
    width: 400,
    height: 300,
    html: '<p>one</p>',
    updatedAt: 1,
    updatedBy: ownerId,
  } as Frame
  const canvas: Canvas = { id: canvasId, ownerId, name: 'Shots', frames: [frame], createdAt: 0, updatedAt: 0 }
  store.init([canvas])
  mocks.renderFrame.mockReset()
})

async function screenshot(args: Record<string, unknown> = {}, clientName?: string) {
  const server = buildMcpServer('Test Owner', ownerId, clientName)
  const client = new Client({ name: 'screenshot-cache-test', version: '1.0.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  await client.connect(a)
  try {
    return await client.callTool({
      name: 'get_frame_screenshot',
      arguments: { frame_id: frame.id, agent_name: 'Agent', ...args },
    })
  } finally {
    await client.close()
    await server.close()
  }
}

const textOf = (result: Awaited<ReturnType<typeof screenshot>>) =>
  (result.content as Array<{ text?: string }>).map((c) => c.text ?? '').join('\n')

const request = (ip: string) => ({
  ext: 'png' as const,
  scale: 1 as const,
  quality: 90,
  preview: false,
  ip,
  isAuthenticated: () => Promise.resolve(false),
})

it('primes the image cache so the preview card’s load is a free cached serve', async () => {
  mocks.renderFrame.mockResolvedValue(Buffer.from('first'))
  const result = await screenshot({ element_id: '  ', selector: '' }, 'ChatGPT')
  expect(result.isError).toBeFalsy()
  expect(result.structuredContent).toBeDefined()
  expect(await getImage(frame, request('ip-a'))).toEqual({ status: 'ok', buf: Buffer.from('first') })
  expect(mocks.renderFrame).toHaveBeenCalledTimes(1)
})

it.each([0, 1500, 10_000])('captures after %i ms without replacing the ordinary preview', async (delay) => {
  mocks.renderFrame.mockResolvedValueOnce(Buffer.from('ordinary')).mockResolvedValue(Buffer.from('timed'))
  await screenshot()
  const result = await screenshot({ delay_ms: delay })
  expect(result.isError).toBeFalsy()
  expect(result.content).toContainEqual(
    expect.objectContaining({ type: 'image', data: Buffer.from('timed').toString('base64') }),
  )
  expect(mocks.renderFrame).toHaveBeenLastCalledWith(expect.objectContaining({ id: frame.id }), 1, { delayMs: delay })
  expect(await getImage(frame, request('ip-c'))).toEqual({ status: 'ok', buf: Buffer.from('ordinary') })
  expect(mocks.renderFrame).toHaveBeenCalledTimes(2)
})

it.each([-1, 0.5, 10_001])('rejects delay_ms of %s before starting a render', async (delay) => {
  expect((await screenshot({ delay_ms: delay })).isError).toBe(true)
  expect(mocks.renderFrame).not.toHaveBeenCalled()
})

it('gives each embedded card its own timed PNG without triggering another render', async () => {
  const capture = async (label: string) => {
    mocks.renderFrame.mockResolvedValueOnce(Buffer.from(label))
    const result = await screenshot({ delay_ms: 1500 }, 'ChatGPT')
    const { frames } = result.structuredContent as { frames: { image_url: string }[] }
    const url = new URL(frames[0]!.image_url)
    expect(url.pathname).toBe(`/i/${frame.id}.png`)
    return url.searchParams.get('capture')!
  }
  const first = await capture('first')
  const second = await capture('second')
  expect(await cachedCapture(frame, first)).toEqual(Buffer.from('first'))
  expect(await cachedCapture(frame, second)).toEqual(Buffer.from('second'))
  expect(cachedCapture({ ...frame, updatedAt: 2 }, first)).toBeUndefined()
  expect(mocks.renderFrame).toHaveBeenCalledTimes(2)
})

it.each(['frame', 'token'])('rejects stale pixels after a mid-render %s edit', async (edit) => {
  frame.html = '<p style="color:var(--brand)">one</p>'
  mocks.renderFrame.mockImplementationOnce(async () => {
    if (edit === 'token') bumpStyle(canvasId, tokenDependency('--brand'))
    else {
      frame.html = '<p>two</p>'
      frame.updatedAt++
    }
    return Buffer.from('stale')
  })
  mocks.renderFrame.mockResolvedValue(Buffer.from('fresh'))
  await screenshot()
  expect(await getImage(frame, request('ip-b'))).toEqual({ status: 'ok', buf: Buffer.from('fresh') })
  expect(mocks.renderFrame).toHaveBeenCalledTimes(2)
})

it.each([
  [{ element_id: 'card01' }, '[data-doop-id="card01"]'],
  [{ selector: '.note', delay_ms: 1500 }, '.note'],
  [{ element_id: '  ', selector: '.note' }, '.note'],
] as const)('returns a crop for %o without priming the whole-frame cache', async (args, layer) => {
  frame.html = '<div data-doop-id="card01" class="note">hi</div>'
  mocks.renderFrame.mockResolvedValueOnce(Buffer.from('crop')).mockResolvedValue(Buffer.from('whole'))
  const result = await screenshot(args, 'ChatGPT')
  expect(result.isError).toBeFalsy()
  expect(mocks.renderFrame).toHaveBeenCalledWith(expect.anything(), 1, {
    layer,
    delayMs: 'delay_ms' in args ? args.delay_ms : undefined,
  })
  expect(result.structuredContent).toBeUndefined()
  expect(textOf(result)).toContain('Screenshot of element')
  expect(await getImage(frame, request('ip-c'))).toEqual({ status: 'ok', buf: Buffer.from('whole') })
})

it.each([
  [{ element_id: 'card01', selector: '.note' }, 'at most one'],
  [{ element_id: 'zzzzzz' }, 'zzzzzz'],
] as const)('rejects %o before rendering', async (args, message) => {
  const result = await screenshot(args, 'ChatGPT')
  expect(result.isError).toBe(true)
  expect(textOf(result)).toContain(message)
  expect(mocks.renderFrame).not.toHaveBeenCalled()
})

it('says so plainly when the named element is not in the render', async () => {
  mocks.renderFrame.mockRejectedValue(new LayerNotFoundError('no element matches .missing'))
  const result = await screenshot({ selector: '.missing' })
  expect(result.isError).toBe(true)
  expect(textOf(result)).toContain('no element matches .missing')
})
