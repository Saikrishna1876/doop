import { afterAll, beforeAll, expect, it } from 'vitest'
import { SEND_WHOLE, compactSave, editedHtml, unpackSpans, type HtmlEdit } from '../shared/compactSave.ts'
import type { FrameViewPage } from '../shared/frameViews.ts'
import type { Canvas, Frame } from '../shared/types.ts'
import { Client, startServer, type Server } from './harness.ts'

/* A browser saves a large frame of components without the instances its edit left alone
   (shared/compactSave.ts), over the routes it uses. */

let server: Server
let owner: Client
let canvasId: string
let frameId: string
let componentId: string

beforeAll(async () => {
  server = await startServer()
  owner = await new Client(server).signUp('compact@test.dev', 'Ada')
  canvasId = ((await (await owner.post('/api/canvases', { name: 'Compact' })).json()) as Canvas).id
  const html = '<b class="tag" data-doop-prop="label">New</b>'
  const made = await owner.post(`/api/canvases/${canvasId}/components`, { name: 'Tag', html, css: '' })
  componentId = ((await made.json()) as { component: { id: string } }).component.id
  const rows = Array.from({ length: 400 }, (_, at) => `<doop-use component="Tag" label="Row ${at}"></doop-use>`)
  const frame = await owner.post(`/api/canvases/${canvasId}/frames`, {
    name: 'Screen',
    html: `<!doctype html><html><head></head><body><p>before</p>${rows.join('')}</body></html>`,
  })
  frameId = ((await frame.json()) as Frame).id
}, 120_000)

afterAll(() => server?.stop())

const stored = async () => {
  const canvas = (await (await owner.get(`/api/canvases/${canvasId}`)).json()) as Canvas
  return canvas.frames.find((frame) => frame.id === frameId)!
}

/** The frame as a browser reads it. */
async function read() {
  const query = `frameId=${frameId}&mode=source&version=1&renderer=worker`
  const page = (await (await owner.get(`/api/canvases/${canvasId}/frame-views?${query}`)).json()) as FrameViewPage
  const [view] = page.views
  if (view?.kind !== 'source' || !view.spans) return undefined
  return { source: view.source, view: (await stored()).html, spans: unpackSpans(view.spans) }
}

const patch = (body: object) => owner.patch(`/api/frames/${frameId}`, body)

it('saves what an edit changes, and is answered with what the server made of it', async () => {
  await expect.poll(read, { timeout: 15_000, interval: 250 }).toBeDefined()
  const held = (await read())!
  const html = held.view.replace('before', 'after').replace('>Row 7<', '>Row seven<')
  const save = compactSave(held, html)!
  expect(save.html.length).toBeLessThan(html.length / 2)

  const answer = await patch(save)
  expect(answer.status).toBe(200)
  const { htmlEdit, ...frame } = (await answer.json()) as Frame & { htmlEdit: HtmlEdit }
  expect(frame).not.toHaveProperty('html')
  const now = await stored()
  expect(frame.updatedAt).toBe(now.updatedAt)
  expect(editedHtml(html, htmlEdit)).toBe(now.html)
  expect(now.html).toMatch(/<p>after<\/p>.*>Row 6<.*>Row seven<.*>Row 8</s)
}, 60_000)

it('asks for the whole document once a component it shows renders something else just as long', async () => {
  const held = (await read())!
  const edit = { find: 'class="tag"', replace: 'class="tug"' }
  expect((await owner.patch(`/api/canvases/${canvasId}/components/${componentId}`, edit)).status).toBe(200)
  /* until the frame is rendered from it, and can be saved compactly again */
  await expect.poll(async () => (await read())?.view.includes('class="tag"'), { timeout: 15_000 }).toBe(false)
  const before = await stored()
  expect(before.html).toHaveLength(held.view.length)

  const html = held.view.replace('after', 'since')
  const refused = await patch(compactSave(held, html)!)
  expect(refused.status).toBe(422)
  expect(await refused.json()).toEqual({ error: SEND_WHOLE })
  expect((await stored()).html).toBe(before.html)

  /* sent whole, what the browser is answered with is what is stored */
  const saved = (await (await patch({ html })).json()) as Frame
  expect(saved.html).toBe(before.html.replace('after', 'since'))
  expect((await stored()).html).toBe(saved.html)
}, 60_000)

it('asks for the whole document once a component it shows is gone, and writes nothing', async () => {
  const held = (await read())!
  const before = await stored()
  expect((await owner.delete(`/api/canvases/${canvasId}/components/${componentId}`)).status).toBe(200)
  const html = held.view.replace('since', 'later')
  const refused = await patch(compactSave(held, html)!)
  expect(refused.status).toBe(422)
  expect(await refused.json()).toEqual({ error: SEND_WHOLE })
  expect((await stored()).updatedAt).toBe(before.updatedAt)

  const whole = await patch({ html })
  expect(whole.status).toBe(200)
  expect(((await whole.json()) as Frame).html).toMatch(/<p>later<\/p>.*>Row 6<.*>Row seven</s)
}, 60_000)
