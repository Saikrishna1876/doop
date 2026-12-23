import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'
import type { Canvas, CanvasMeta, Frame } from '../shared/types'
import { Client, startServer, type Server } from './harness.ts'

/* "Set as thumbnail" and the stored dashboard preview, through the HTTP API
   and across a restart (the preview is read without the canvas's HTML). */

let server: Server
let owner: Client
let viewer: Client

beforeAll(async () => {
  server = await startServer()
  owner = await new Client(server).signUp('thumb@test.dev', 'Thumb Owner')
  viewer = await new Client(server).signUp('thumb-viewer@test.dev', 'Thumb Viewer')
}, 60_000)

afterAll(() => server?.stop())

async function listed(client: Client, canvasId: string): Promise<CanvasMeta | undefined> {
  const canvases = (await (await client.get('/api/canvases')).json()) as CanvasMeta[]
  return canvases.find((c) => c.id === canvasId)
}

it('previews the first frame, a picked thumbnail instead, and the first again once it is reset', async () => {
  const canvas: Canvas = await (await owner.post('/api/canvases', { name: 'Thumbs' })).json()
  const cover: Frame = await (await owner.post(`/api/canvases/${canvas.id}/frames`, { name: 'Cover', x: 0 })).json()
  const later: Frame = await (
    await owner.post(`/api/canvases/${canvas.id}/frames`, { name: 'Later', x: 2000, y: 0 })
  ).json()
  /* editing the later frame does not move the preview to it */
  await owner.patch(`/api/frames/${later.id}`, { html: '<p>newer</p>' })
  expect((await listed(owner, canvas.id))?.previewFrameId).toBe(cover.id)
  /* the web app does not show it; the native apps still read it */
  expect((await listed(owner, canvas.id))?.frameCount).toBe(2)

  const picked = await owner.put(`/api/canvases/${canvas.id}/thumbnail`, { frameId: later.id })
  expect(picked.status).toBe(200)
  expect((await listed(owner, canvas.id))?.previewFrameId).toBe(later.id)
  const read: Canvas = await (await owner.get(`/api/canvases/${canvas.id}`)).json()
  expect(read.thumbnailFrameId).toBe(later.id)

  expect((await owner.put(`/api/canvases/${canvas.id}/thumbnail`, { frameId: null })).status).toBe(200)
  expect((await listed(owner, canvas.id))?.previewFrameId).toBe(cover.id)
})

it('previews nothing once every frame is hidden', async () => {
  const canvas: Canvas = await (await owner.post('/api/canvases', { name: 'All hidden' })).json()
  const only: Frame = await (await owner.post(`/api/canvases/${canvas.id}/frames`, { name: 'Only' })).json()
  expect((await listed(owner, canvas.id))?.previewFrameId).toBe(only.id)
  await owner.patch(`/api/frames/${only.id}`, { hidden: true })
  expect((await listed(owner, canvas.id))?.previewFrameId).toBeUndefined()
})

it('refuses a frame of another canvas, a malformed body and a person without edit access', async () => {
  const canvas: Canvas = await (await owner.post('/api/canvases', { name: 'Guarded' })).json()
  const other: Canvas = await (await owner.post('/api/canvases', { name: 'Elsewhere' })).json()
  const foreign: Frame = await (await owner.post(`/api/canvases/${other.id}/frames`, { name: 'Foreign' })).json()
  expect((await owner.put(`/api/canvases/${canvas.id}/thumbnail`, { frameId: foreign.id })).status).toBe(404)
  expect((await owner.put(`/api/canvases/${canvas.id}/thumbnail`, { frameId: 7 })).status).toBe(400)
  expect((await viewer.put(`/api/canvases/${canvas.id}/thumbnail`, { frameId: null })).status).toBe(403)
})

it('keeps the picked thumbnail and the preview across a restart, and follows it to a copy', async () => {
  const canvas: Canvas = await (await owner.post('/api/canvases', { name: 'Durable thumb' })).json()
  await owner.post(`/api/canvases/${canvas.id}/frames`, { name: 'First', x: 0 })
  const second: Frame = await (await owner.post(`/api/canvases/${canvas.id}/frames`, { name: 'Second', x: 900 })).json()
  await owner.put(`/api/canvases/${canvas.id}/thumbnail`, { frameId: second.id })
  await server.settleWrites()

  const dataDir = server.dataDir
  await server.stop({ keepData: true })
  server = await startServer({}, dataDir)
  owner = new Client(server)
  expect(
    (await owner.post('/api/auth/sign-in/email', { email: 'thumb@test.dev', password: 'password12345' })).status,
  ).toBe(200)

  /* the listing does not load the canvas: the stored preview answers */
  expect((await listed(owner, canvas.id))?.previewFrameId).toBe(second.id)
  const copy: Canvas = await (await owner.post(`/api/canvases/${canvas.id}/duplicate`, {})).json()
  const copiedSecond = copy.frames.find((f) => f.name === 'Second')!
  expect(copy.thumbnailFrameId).toBe(copiedSecond.id)
  expect((await listed(owner, copy.id))?.previewFrameId).toBe(copiedSecond.id)
}, 60_000)

it('moves the preview on when its frame is hidden while the next page is not in memory', async () => {
  const canvas: Canvas = await (await owner.post('/api/canvases', { name: 'Two pages' })).json()
  const first = canvas.pages![0]!
  const pages = await owner.req(`/api/canvases/${canvas.id}/pages`, {
    method: 'PUT',
    body: JSON.stringify({ pages: [first, { id: 'later', name: 'Later' }], expectedPages: canvas.pages }),
  })
  expect(pages.status).toBe(200)
  const cover: Frame = await (await owner.post(`/api/canvases/${canvas.id}/frames`, { name: 'Cover' })).json()
  const next: Frame = await (
    await owner.post(`/api/canvases/${canvas.id}/frames`, { name: 'Next', pageId: 'later' })
  ).json()
  expect(next.pageId).toBe('later')
  expect((await listed(owner, canvas.id))?.previewFrameId).toBe(cover.id)
  await server.settleWrites()

  const dataDir = server.dataDir
  await server.stop({ keepData: true })
  server = await startServer({}, dataDir)
  owner = new Client(server)
  expect(
    (await owner.post('/api/auth/sign-in/email', { email: 'thumb@test.dev', password: 'password12345' })).status,
  ).toBe(200)

  /* hiding the cover reads its own page only: the next page's frame is read for the preview */
  expect((await owner.patch(`/api/frames/${cover.id}`, { hidden: true })).status).toBe(200)
  await expect.poll(async () => (await listed(owner, canvas.id))?.previewFrameId, { timeout: 10_000 }).toBe(next.id)
}, 60_000)

it('upgrades a stored automatic banner on listing and fits a manually picked one', async () => {
  const canvas: Canvas = await (await owner.post('/api/canvases', { name: 'Banner' })).json()
  const banner: Frame = await (
    await owner.post(`/api/canvases/${canvas.id}/frames`, {
      name: 'Read me',
      width: 4520,
      height: 120,
      x: 0,
      y: 0,
    })
  ).json()
  const screen: Frame = await (
    await owner.post(`/api/canvases/${canvas.id}/frames`, {
      name: 'Screen',
      width: 1440,
      height: 900,
      x: 0,
      y: 200,
    })
  ).json()
  expect((await listed(owner, canvas.id))?.previewFrameId).toBe(screen.id)
  await server.settleWrites()
  const dataDir = server.dataDir
  await server.stop({ keepData: true })
  const db = new PGlite(path.join(dataDir, 'data', 'pg'))
  try {
    await db.query('UPDATE canvases SET preview_frame_id = $1 WHERE id = $2', [banner.id, canvas.id])
  } finally {
    await db.close()
  }
  server = await startServer({}, dataDir)
  owner = new Client(server)
  expect(
    (await owner.post('/api/auth/sign-in/email', { email: 'thumb@test.dev', password: 'password12345' })).status,
  ).toBe(200)
  await expect.poll(async () => (await listed(owner, canvas.id))?.previewFrameId, { timeout: 10_000 }).toBe(screen.id)
  expect((await listed(owner, canvas.id))?.fitPreview).toBeUndefined()
  await owner.put(`/api/canvases/${canvas.id}/thumbnail`, { frameId: banner.id })
  expect(await listed(owner, canvas.id)).toMatchObject({ previewFrameId: banner.id, fitPreview: true })
  // A cold dashboard reads the manual choice and its dimensions from rows alone.
  await server.settleWrites()
  await server.stop({ keepData: true })
  server = await startServer({}, dataDir)
  owner = new Client(server)
  expect(
    (await owner.post('/api/auth/sign-in/email', { email: 'thumb@test.dev', password: 'password12345' })).status,
  ).toBe(200)
  expect(await listed(owner, canvas.id)).toMatchObject({ previewFrameId: banner.id, fitPreview: true })
}, 60_000)
