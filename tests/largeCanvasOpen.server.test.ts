import WebSocket from 'ws'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Canvas, Frame, ServerMessage } from '../shared/types.ts'
import { Client, startServer, type Server } from './harness.ts'

/* A canvas whose frames of components are more than the server keeps written out. Whoever is sent
   it whole, or copies it, gets every frame, and no turn of the event loop writes out more than a
   few of them: the harness makes that an error (DOOP_WRITE_OUT_GUARD, server/writeOutGuard.ts), so
   a pass that does fails the join, the page or the copy here. */

const FRAMES = 54

let server: Server
let owner: Client
let canvas: Canvas
let frames: Frame[]
const sockets: WebSocket[] = []

beforeAll(async () => {
  server = await startServer()
  owner = await new Client(server).signUp('large-canvas@test.dev', 'Ada')
  canvas = await (await owner.post('/api/canvases', { name: 'Large' })).json()
  const component = async (name: string, html: string) =>
    expect((await owner.post(`/api/canvases/${canvas.id}/components`, { name, html })).status).toBe(200)
  await component('Tag', '<b class="tag"><i class="dot"></i><span data-doop-prop="label">New</span></b>')
  await component('Cell', '<div class="cell"><p>Title</p><doop-use component="Tag" label="in cell"></doop-use></div>')
  await component('Row', `<section>${'<doop-use component="Cell"></doop-use>'.repeat(8)}</section>`)
  const rows = '<doop-use component="Row"></doop-use>'.repeat(190)
  const make = async (n: number) => {
    const html = `<!doctype html><html><head></head><body><p>frame ${n}</p>${rows}</body></html>`
    const made = await owner.post(`/api/canvases/${canvas.id}/frames`, { name: `Screen ${n}`, html })
    expect(made.status).toBe(200)
    return (await made.json()) as Frame
  }
  const first = await make(0)
  const rest = Array.from({ length: FRAMES - 1 }, (_, at) => at + 1)
  frames = [first]
  while (rest.length) frames.push(...(await Promise.all(rest.splice(0, 6).map(make))))
  /* more characters than server/frameHtml.ts keeps written out */
  expect(frames.reduce((length, { html }) => length + html.length, 0)).toBeGreaterThan(32 * 1024 * 1024)
  await server.settleWrites()
}, 120_000)

afterAll(async () => {
  for (const socket of sockets) socket.close()
  await server?.stop()
})

/** Join the canvas, and answer what waits for a message of a type. */
async function join(as: object) {
  const socket = new WebSocket(`ws://localhost:${server.port}/ws`, {
    headers: { Cookie: owner.header() },
    maxPayload: 0,
  })
  sockets.push(socket)
  const messages: ServerMessage[] = []
  socket.on('message', (data) => messages.push(JSON.parse(String(data)) as ServerMessage))
  await new Promise((resolve) => socket.once('open', resolve))
  const who = { clientId: `large-${Math.random()}`, name: 'Ada', kind: 'user' }
  socket.send(JSON.stringify({ type: 'join', canvasId: canvas.id, ...who, ...as }))
  return {
    ask: (message: object) => socket.send(JSON.stringify(message)),
    async next<Type extends ServerMessage['type']>(type: Type) {
      const find = () =>
        messages.find((message): message is Extract<ServerMessage, { type: Type }> => message.type === type)
      await expect
        .poll(() => find() !== undefined || socket.readyState !== WebSocket.OPEN, { timeout: 25_000 })
        .toBe(true)
      const message = find()
      if (!message) throw new Error(`the socket closed before ${type}`)
      return message
    },
  }
}

function expectWhole(sent: readonly { id: string; html?: string }[]) {
  const html = new Map(sent.map((frame) => [frame.id, frame.html ?? '']))
  frames.forEach(({ id, html: made }, n) => {
    expect(html.get(id)).toContain(`<p>frame ${n}</p>`)
    expect(html.get(id)!.length).toBeGreaterThanOrEqual(made.length)
  })
}

it('opens whole for clients from before page loading, several at once', async () => {
  const joined = await Promise.all([join({}), join({}), join({ composesFrames: true })])
  for (const client of joined) expectWhole((await client.next('init')).canvas.frames)
}, 60_000)

it('opens on its page, and sends the page again when asked', async () => {
  const client = await join({ pagesOnDemand: true, composesFrames: true })
  const { canvas: opened, loadedPageIds } = await client.next('init')
  expectWhole(opened.frames)
  client.ask({ type: 'page:load', pageId: loadedPageIds![0] })
  expectWhole((await client.next('page:frames')).frames)
}, 60_000)

it('copies its page and the whole canvas', async () => {
  const pageId = canvas.pages?.[0]?.id ?? `${canvas.id}:page1`
  const [copied, page] = [
    await owner.post(`/api/canvases/${canvas.id}/duplicate`, {}),
    await owner.post(`/api/canvases/${canvas.id}/pages/${pageId}/duplicate`, {}),
  ]
  expect([copied.status, page.status]).toEqual([200, 200])
  const copy = (await (await owner.get(`/api/canvases/${((await copied.json()) as Canvas).id}`)).json()) as Canvas
  const words = copy.frames.map(({ html }) => /<p>(frame \d+)<\/p>/.exec(html)?.[1])
  expect(new Set(words.filter(Boolean))).toEqual(new Set(frames.map((_, n) => `frame ${n}`)))
}, 60_000)
