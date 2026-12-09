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
import { getImage } from '../server/previews.ts'
import { bumpStyle, tokenDependency } from '../server/styleVersion.ts'
import { store } from '../server/store.ts'

const ownerId = 'test-owner-id'
const canvasId = 'shot-canvas'
let frame: Frame

beforeEach(() => {
  frame = {
    id: 'shot-frame',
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

async function screenshot(args: Record<string, unknown> = {}) {
  const server = buildMcpServer('Test Owner', ownerId)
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
  const result = await screenshot()
  expect(result.isError).toBeFalsy()
  expect(await getImage(frame, request('ip-a'))).toEqual({ status: 'ok', buf: Buffer.from('first') })
  expect(mocks.renderFrame).toHaveBeenCalledTimes(1)
})

it('never files a screenshot under an edit that landed while it rendered', async () => {
  mocks.renderFrame.mockImplementationOnce(async () => {
    /* a collaborator edits the frame while Chromium is still rendering the old HTML */
    frame.html = '<p>two</p>'
    frame.updatedAt = 2
    return Buffer.from('stale')
  })
  mocks.renderFrame.mockResolvedValue(Buffer.from('fresh'))
  await screenshot()
  expect(await getImage(frame, request('ip-b'))).toEqual({ status: 'ok', buf: Buffer.from('fresh') })
  expect(mocks.renderFrame).toHaveBeenCalledTimes(2)
})

it('never files a render under a token change that landed while it rendered', async () => {
  frame.html = '<p style="color:var(--brand)">one</p>'
  mocks.renderFrame.mockImplementationOnce(async () => {
    /* a token change lands while Chromium renders the older pixels */
    bumpStyle(canvasId, tokenDependency('--brand'))
    return Buffer.from('stale')
  })
  mocks.renderFrame.mockResolvedValue(Buffer.from('fresh'))
  await screenshot()
  expect(await getImage(frame, request('ip-s'))).toEqual({ status: 'ok', buf: Buffer.from('fresh') })
  expect(mocks.renderFrame).toHaveBeenCalledTimes(2)
})

it('cuts the screenshot to one element named by element_id or selector', async () => {
  frame.html = '<div data-doop-id="card01" class="note">hi</div>'
  mocks.renderFrame.mockResolvedValue(Buffer.from('crop'))

  const byId = await screenshot({ element_id: 'card01' })
  expect(byId.isError).toBeFalsy()
  expect(mocks.renderFrame).toHaveBeenCalledWith(expect.anything(), 1, { layer: '[data-doop-id="card01"]' })
  expect(textOf(byId)).toContain('element card01')

  const bySelector = await screenshot({ selector: '.note' })
  expect(bySelector.isError).toBeFalsy()
  expect(mocks.renderFrame).toHaveBeenLastCalledWith(expect.anything(), 1, { layer: '.note' })
})

it('refuses to name two elements, or an element the frame does not carry, before rendering', async () => {
  frame.html = '<div data-doop-id="card01">hi</div>'
  mocks.renderFrame.mockResolvedValue(Buffer.from('crop'))

  const both = await screenshot({ element_id: 'card01', selector: '.note' })
  expect(both.isError).toBe(true)
  expect(textOf(both)).toContain('at most one')

  const missing = await screenshot({ element_id: 'zzzzzz' })
  expect(missing.isError).toBe(true)
  expect(textOf(missing)).toContain('zzzzzz')
  expect(mocks.renderFrame).not.toHaveBeenCalled()
})

it('reads blank element names as not given, like export_layer', async () => {
  frame.html = '<div class="note">hi</div>'
  mocks.renderFrame.mockResolvedValue(Buffer.from('crop'))

  const blankId = await screenshot({ element_id: '', selector: '.note' })
  expect(blankId.isError).toBeFalsy()
  expect(mocks.renderFrame).toHaveBeenLastCalledWith(expect.anything(), 1, { layer: '.note' })

  const blankOnly = await screenshot({ element_id: '  ', selector: '' })
  expect(blankOnly.isError).toBeFalsy()
  expect(mocks.renderFrame).toHaveBeenLastCalledWith(expect.anything(), 1, {})
})

it('says so plainly when the named element is not in the render', async () => {
  mocks.renderFrame.mockRejectedValue(new LayerNotFoundError('no element matches .missing'))
  const result = await screenshot({ selector: '.missing' })
  expect(result.isError).toBe(true)
  expect(textOf(result)).toContain('no element matches .missing')
})

it('never primes the whole-frame cache with a layer crop', async () => {
  frame.html = '<div data-doop-id="card01">hi</div>'
  frame.updatedAt = 99 /* a stamp no earlier test in this file primed under */
  mocks.renderFrame.mockResolvedValue(Buffer.from('crop'))
  const result = await screenshot({ element_id: 'card01' })
  expect(result.isError).toBeFalsy()
  mocks.renderFrame.mockResolvedValue(Buffer.from('whole'))
  expect(await getImage(frame, request('ip-c'))).toEqual({ status: 'ok', buf: Buffer.from('whole') })
})
