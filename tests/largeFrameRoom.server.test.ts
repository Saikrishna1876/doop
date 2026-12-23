import WebSocket from 'ws'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { FrameViewPage } from '../shared/frameViews.ts'
import type { Canvas, Frame, ServerMessage } from '../shared/types.ts'
import { Client, startServer, type Server } from './harness.ts'

/* A large frame of components is held as its references (server/frameMaps.ts). Whoever is in
   its canvas is sent it like any other: whole, and composed for a client that does not compose. */

let server: Server
let owner: Client
let canvas: Canvas
let frame: Frame
let componentId: string

const framePath = () =>
  `/api/canvases/${canvas.id}/frame-views?frameId=${frame.id}&mode=source&version=1&renderer=worker`

/** Is the frame held as its references by now? Only such a one is answered with its spans. */
async function held() {
  const page = (await (await owner.get(framePath())).json()) as FrameViewPage
  const [view] = page.views
  return view?.kind === 'source' && !!view.spans
}

beforeAll(async () => {
  server = await startServer()
  owner = await new Client(server).signUp('large-room@test.dev', 'Ada')
  canvas = await (await owner.post('/api/canvases', { name: 'Large' })).json()
  const html = '<b class="tag" data-doop-prop="label">New</b>'
  const made = await owner.post(`/api/canvases/${canvas.id}/components`, { name: 'Tag', html, css: '.tag{color:teal}' })
  componentId = ((await made.json()) as { component: { id: string } }).component.id
  const rows = Array.from({ length: 400 }, (_, at) => `<doop-use component="Tag" label="Row ${at}"></doop-use>`)
  const body = `<!doctype html><html><head></head><body><p>before</p>${rows.join('')}</body></html>`
  frame = await (await owner.post(`/api/canvases/${canvas.id}/frames`, { name: 'Screen', html: body })).json()
}, 120_000)

afterAll(() => server?.stop())

async function join(composesFrames: boolean) {
  const messages: ServerMessage[] = []
  const socket = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { Cookie: owner.header() } })
  socket.on('message', (data) => messages.push(JSON.parse(String(data)) as ServerMessage))
  await new Promise((resolve) => socket.once('open', resolve))
  const who = { clientId: `room-${Math.random()}`, name: 'Ada', kind: 'user' }
  socket.send(JSON.stringify({ type: 'join', canvasId: canvas.id, ...who, composesFrames }))
  /** the frame as this client was last sent it */
  const shown = () => {
    const sent = messages.flatMap((message) => {
      if (message.type === 'init') return message.canvas.frames
      return message.type === 'frame:updated' ? [message.frame] : []
    })
    return sent.filter(({ id, html }) => id === frame.id && html !== undefined).at(-1)?.html ?? ''
  }
  return { shown, close: () => socket.close() }
}

it.each([
  { client: 'composes', composes: true, edit: 'first', style: 'one' },
  { client: 'does not compose', composes: false, edit: 'second', style: 'two' },
])(
  'sends the frame, its edits and its component changes to a client that $client',
  async (given) => {
    const soon = { timeout: 15_000 }
    await expect.poll(held, soon).toBe(true)
    const client = await join(given.composes)
    try {
      await expect.poll(client.shown, soon).toMatch(/>Row 0<.*>Row 399</s)
      expect(client.shown().includes('{color:teal}')).toBe(!given.composes)

      const { frames } = (await (await owner.get(`/api/canvases/${canvas.id}`)).json()) as Canvas
      const edited = `<p>${given.edit}</p>`
      const html = frames.find(({ id }) => id === frame.id)!.html.replace(/<p>\w+<\/p>/, edited)
      expect((await owner.patch(`/api/frames/${frame.id}`, { html })).status).toBe(200)
      await expect.poll(client.shown, soon).toContain(edited)
      await expect.poll(held, soon).toBe(true)

      const template = { find: 'class="tag', replace: `class="tag ${given.style}` }
      const changed = await owner.patch(`/api/canvases/${canvas.id}/components/${componentId}`, template)
      expect(changed.status).toBe(200)
      await expect.poll(client.shown, soon).toContain(`class="tag ${given.style}`)
      expect(client.shown()).toContain(edited)
      expect(client.shown().includes('{color:teal}')).toBe(!given.composes)
    } finally {
      client.close()
    }
  },
  90_000,
)
