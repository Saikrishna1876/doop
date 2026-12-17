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
import { cachedCapture, getImage } from '../server/previews.ts'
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

async function screenshot(delay_ms?: number, clientName?: string) {
  const server = buildMcpServer('Test Owner', ownerId, clientName)
  const client = new Client({ name: 'screenshot-cache-test', version: '1.0.0' })
  const [a, b] = InMemoryTransport.createLinkedPair()
  await server.connect(b)
  await client.connect(a)
  try {
    return await client.callTool({
      name: 'get_frame_screenshot',
      arguments: { frame_id: frame.id, agent_name: 'Agent', delay_ms },
    })
  } finally {
    await client.close()
    await server.close()
  }
}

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

it.each([0, 1500, 10_000])('captures after %i ms without replacing the ordinary preview', async (delay) => {
  mocks.renderFrame.mockResolvedValueOnce(Buffer.from('ordinary')).mockResolvedValue(Buffer.from('timed'))
  await screenshot()
  const result = await screenshot(delay)
  expect(result.isError).toBeFalsy()
  expect(result.content).toContainEqual(
    expect.objectContaining({ type: 'image', data: Buffer.from('timed').toString('base64') }),
  )
  expect(mocks.renderFrame).toHaveBeenLastCalledWith(expect.objectContaining({ id: frame.id }), 1, { delayMs: delay })
  expect(await getImage(frame, request('ip-c'))).toEqual({ status: 'ok', buf: Buffer.from('ordinary') })
  expect(mocks.renderFrame).toHaveBeenCalledTimes(2)
})

it.each([-1, 0.5, 10_001])('rejects delay_ms of %s before starting a render', async (delay) => {
  expect((await screenshot(delay)).isError).toBe(true)
  expect(mocks.renderFrame).not.toHaveBeenCalled()
})

it('gives each embedded card its own timed PNG without triggering another render', async () => {
  const capture = async (label: string) => {
    mocks.renderFrame.mockResolvedValueOnce(Buffer.from(label))
    const result = await screenshot(1500, 'ChatGPT')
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
