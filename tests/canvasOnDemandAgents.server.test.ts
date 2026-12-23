import { afterAll, beforeAll, expect, it } from 'vitest'
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import type { Canvas, Frame } from '../shared/types.ts'
import { Client, startServer, type Server } from './harness.ts'

/* Canvases on demand, for agents: a canvas nothing uses leaves the server's memory, and an MCP call
   that names it, or names only one of its frames, reads it again (toolLoads.ts, store.openFrame).
   Its decisions are read when it opens, not at boot. A short CANVAS_IDLE_MS, so the sweep runs
   every second. canvasOnDemand.server.test.ts covers the routes. */

let server: Server
let agent: McpClient
let canvas: Canvas
let frame: Frame
/** canvases boot read (the template's welcome canvas): never opened, so never dropped */
let atBoot: number

beforeAll(async () => {
  server = await startServer({ CANVAS_IDLE_MS: '1000' })
  atBoot = await inMemory()
  const owner = await new Client(server).signUp('ondemand-agent@test.dev', 'On Demand')
  canvas = await (await owner.post('/api/canvases', { name: 'Agent canvas' })).json()
  frame = await (
    await owner.post(`/api/canvases/${canvas.id}/frames`, { name: 'Card', html: '<p>kept card</p>' })
  ).json()
  const { secret } = (await (await owner.post('/api/agent-keys', { name: 'On demand' })).json()) as { secret: string }
  agent = new McpClient({ name: 'on-demand-agent', version: '1.0.0' })
  await agent.connect(
    new StreamableHTTPClientTransport(new URL('/mcp', server.base), {
      requestInit: { headers: { Authorization: `Bearer ${secret}` } },
    }),
  )
}, 120_000)

afterAll(async () => {
  await agent?.close()
  await server?.stop()
})

/** canvases in the server's memory, as /healthz/store reports them */
async function inMemory(): Promise<number> {
  return ((await (await fetch(`${server.base}/healthz/store`)).json()) as { canvases: number }).canvases
}

/** the canvas leaves memory once the agent's presence on it has gone too (about 25 s) */
const dropped = () => expect.poll(inMemory, { timeout: 45_000, interval: 250 }).toBe(atBoot)

/** A tool's text answer; throws on an error answer. */
async function call(name: string, args: Record<string, unknown>): Promise<string> {
  const result = (await agent.callTool({ name, arguments: { ...args, agent_name: 'Tester' } })) as {
    isError?: boolean
    content: { type: string; text?: string }[]
  }
  const text = result.content.find((part) => part.type === 'text')?.text ?? ''
  if (result.isError) throw new Error(`${name}: ${text}`)
  return text
}

it('answers MCP calls on a dropped canvas, by its id and by a frame alone', async () => {
  expect(await call('save_decision', { canvas_id: canvas.id, decision: 'Keep the card corners round' })).toContain(
    'Saved to the canvas Memory',
  )
  await call('set_guidelines', { canvas_id: canvas.id, name: 'brand', markdown: '- Round corners' })
  await dropped()

  /* listed without being opened: its style guides counted from the table */
  const listed = JSON.parse(await call('list_canvases', {})) as { id: string; guidelinesCount: number }[]
  expect(listed.find((entry) => entry.id === canvas.id)?.guidelinesCount).toBe(1)
  expect(await inMemory()).toBe(atBoot)

  /* only the frame named: its canvas is found by the frame's row, and opened */
  expect(await call('get_frame', { frame_id: frame.id })).toContain('kept card')
  expect(await inMemory()).toBe(atBoot + 1)

  /* its decisions left memory with it and were read again as it opened */
  expect(await call('save_decision', { canvas_id: canvas.id, decision: 'Keep the card corners round' })).toContain(
    'Already in Memory',
  )
}, 120_000)
