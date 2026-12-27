import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, it } from 'vitest'
import sharp from 'sharp'
import type { Canvas, Frame } from '../shared/types.ts'
import { Client, sharedServer, type Server } from './harness.ts'

let server: Server
let owner: Client
let canvas: Canvas
const font = readFileSync(new URL('./fixtures/fonts/nunito-sans-bold-italic.woff2', import.meta.url))
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
)
const image = `data:image/png;base64,${png.toString('base64')}`
const frames = () => `/api/canvases/${canvas.id}/frames`

beforeAll(async () => {
  server = await sharedServer()
  owner = await new Client(server).signUp('inline-files@test.dev', 'Editor')
  canvas = await (await owner.post('/api/canvases', { name: 'Documents' })).json()
}, 70_000)
afterAll(() => server?.stop())

it('stores a multi-megabyte document as the original CSS and markup with reusable, absolute asset URLs', async () => {
  const jpeg = await sharp(png).jpeg().toBuffer()
  const webp = await sharp(png).webp().toBuffer()
  const face = `@font-face { font-family: inter; src: url("data:font/woff2;base64,${font.toString('base64')}") }`
  const html = `<html><head><base href="https://another.example/"><style>
    ${face.repeat(Math.ceil(2_000_000 / face.length))}
    .photo{ background-image: url('data:image/jpeg;charset=utf-8;base64,${jpeg.toString('base64')}') }
    .icon{ background: url(data:image/webp;base64,${webp.toString('base64')}) }
    </style></head><body><img class="object-contain" src="${image}">
    <div style="background: url(&quot;${image}&quot;)"></div></body></html>`
  const response = await owner.post(frames(), { name: 'Large', html })
  expect(response.status).toBe(200)
  const saved: Frame = await response.json()
  expect(saved.html.length).toBeLessThan(50_000)
  expect(saved.html).not.toContain(';base64,')
  expect(saved.html).toContain('font-family: inter')
  expect(saved.html).toContain('class="object-contain"')
  const urls = saved.html.match(/https?:\/\/[^\s"'()&]+\/a\/[\w-]+\.\w+/g) ?? []
  expect(new Set(urls).size).toBe(4)
  expect(urls.filter((url) => url.endsWith('.png'))).toHaveLength(2)
  for (const [ext, mime, bytes] of [
    ['woff2', 'font/woff2', font],
    ['jpg', 'image/jpeg', jpeg],
    ['webp', 'image/webp', webp],
    ['png', 'image/png', png],
  ] as const) {
    const url = urls.find((value) => value.endsWith('.' + ext))!
    expect(url.startsWith(server.base + '/a/')).toBe(true)
    const file = await fetch(url)
    expect(file.headers.get('content-type')).toContain(mime)
    expect(Buffer.from(await file.arrayBuffer()).equals(bytes)).toBe(true)
  }

  const wrapped = image.replace('iVBORw0K', 'iVBORw0K\n  ').replace('image/png', 'application/octet-stream')
  const edit = await owner.patch('/api/frames/' + saved.id, {
    html: `<img src="${wrapped}"><img src=${image} hidden><img srcset="${image} 1x, ${image} 2x">`,
    expectedUpdatedAt: saved.updatedAt,
  })
  expect(edit.status).toBe(200)
  const updated: Frame = await edit.json()
  const url = urls.find((value) => value.endsWith('.png'))!
  expect(updated.html).toContain(`src="${url}"`)
  expect(updated.html).toContain(`srcset="${url} 1x, ${url} 2x"`)
  expect(updated.html.split(url)).toHaveLength(5)
  expect(updated.html).toContain(' hidden')
  const current: Canvas = await (await owner.get('/api/canvases/' + canvas.id)).json()
  expect(current.frames.find((frame) => frame.id === saved.id)?.html).toBe(updated.html)
})

it('extracts every byte of wrapped CSS images inside HTML-encoded quotes', async () => {
  const wrapped = image.replace('iVBORw0K', 'iVBORw0K ').replace('CAQAA', 'CAQAA\n  ')
  const quotes = ['&quot;', '&apos;', '&#34;', '&#39;', '&#x22;', '&#x27;']
  const html = quotes.map((q) => `<div style="background:url(${q}${wrapped}${q})"></div>`).join('')
  const response = await owner.post(frames(), { html })
  expect(response.status).toBe(200)
  const saved: Frame = await response.json()
  const url = saved.html.match(/https?:\/\/[^\s"'()&]+\/a\/[\w-]+\.png/)![0]
  expect(Buffer.from(await (await fetch(url)).arrayBuffer()).equals(png)).toBe(true)
  expect(saved.html).toBe(html.replaceAll(wrapped, url))
})

/* Each was accepted once, so a stored frame can hold it: none is a file an asset can be made of. */
const unsupported = {
  'a video': 'data:video/mp4;base64,QUJD',
  'a broken picture': 'data:image/png;base64,AAAA',
  'an empty picture': 'data:image/gif;base64,',
  'a favicon': 'data:image/x-icon;base64,AAABAAEAEBAAAAEAIABoBAAAFgAAAA==',
  'bad padding': image + '=',
  'a picture called text': image.replace('image/png', 'text/plain'),
  'a long block of base64': 'QUJD'.repeat(1024),
}

it.each(Object.entries(unsupported))(
  'brings back a frame, or an element cut from one, with %s',
  async (_name, data) => {
    const held = `<main><p>Kept</p><div title="${data}"></div></main>`
    const made: Frame = await (await owner.post(frames(), { name: 'Held', html: held })).json()
    expect(made.html).toBe(held)

    /* undo of an edit saves the document as it was */
    const cut = await owner.patch('/api/frames/' + made.id, { html: '<main><p>Kept</p></main>' })
    expect(cut.status).toBe(200)
    const undone = await owner.patch('/api/frames/' + made.id, { html: held })
    expect(undone.status).toBe(200)
    expect((await undone.json()).html).toBe(held)

    /* undo of a delete makes the frame again: the server has nothing of it left to compare with */
    expect((await owner.delete('/api/frames/' + made.id)).status).toBe(200)
    const again = await owner.post(frames(), { name: 'Held', html: held })
    expect(again.status).toBe(200)
    expect((await again.json()).html).toBe(held)
  },
)

it('still moves the files it can out of a document that also holds what it cannot', async () => {
  const video = `<video src="${unsupported['a video']}"></video>`
  /* the same picture again, run into text that is no part of it: no address can stand there */
  const run = `<p title="${image}!"></p>`
  const response = await owner.post(frames(), { html: `<img src="${image}">${video}${run}` })
  expect(response.status).toBe(200)
  const { html }: Frame = await response.json()
  expect(html).toMatch(/^<img src="[^"]+\/a\/[\w-]+\.png">/)
  expect(html.slice(html.indexOf('<video'))).toBe(video + run)
})

it('reuses a file within a canvas and gives other canvases their own URL', async () => {
  const other: Canvas = await (await owner.post('/api/canvases', { name: 'Other' })).json()
  async function save(id: string) {
    const response = await owner.post(`/api/canvases/${id}/frames`, { html: `<img src="${image}">` })
    expect(response.status).toBe(200)
    const frame: Frame = await response.json()
    const url = frame.html.match(/\/a\/[\w-]+\.png/)?.[0]
    expect(url).toBeDefined()
    return url
  }
  const first = await save(canvas.id)
  expect(await save(canvas.id)).toBe(first)
  expect(await save(other.id)).not.toBe(first)
})

it('stores none of a document with too many distinct files, and keeps it as it is', async () => {
  const html = Array.from({ length: 257 }, (_, i) => {
    const svg = Buffer.from(`<svg width="${i}"/>`).toString('base64')
    return `<img src="data:image/svg+xml;base64,${svg}">`
  }).join('')
  const response = await owner.post(frames(), { html })
  expect(response.status).toBe(200)
  expect((await response.json()).html).toBe(html)
})

it('blocks a split data URL on the browser append endpoint', async () => {
  const frame: Frame = await (await owner.post(frames(), { name: 'Stream' })).json()
  const append = (html_chunk: string, start: boolean) =>
    owner.post(`/api/frames/${frame.id}/append`, { start, html_chunk, done: !start })
  expect((await append('<img src="data:image/png;bas', true)).status).toBe(200)
  expect((await append('e64,iVBORw0KGgo=">', false)).status).toBe(422)
  expect((await append('<p>Recovered</p>', true)).status).toBe(200)
  expect((await append('</body>', false)).status).toBe(200)
})

it('blocks new inline component CSS, instance values and replacements that complete a data URL', async () => {
  const path = `/api/canvases/${canvas.id}/components`
  const html = '<span data-doop-prop="label">data:image/png;pending</span>'
  expect((await owner.post(path, { name: 'Bad', html, css: `.x{background:url(${image})}` })).status).toBe(400)
  const created = await owner.post(path, { name: 'Good', html, props: [{ name: 'label', type: 'text' }] })
  expect(created.status).toBe(200)
  const { component } = await created.json()
  const change = await owner.patch(path + '/' + component.id, { find: 'pending', replace: 'base64,AAAA' })
  expect(change.status).toBe(400)
  expect((await change.json()).error).toContain('base64')
  const frame: Frame = await (await owner.post(frames(), { name: 'Page', html: '<main></main>' })).json()
  const inserted = await owner.post('/api/frames/' + frame.id + '/instances', {
    component: component.id,
    props: { label: image },
  })
  expect(inserted.status).toBe(400)
  expect((await inserted.json()).error).toContain('base64')
})

it('rehosts sync snapshots before comparison, without changing an unchanged replay', async () => {
  const key = await (await owner.post(`/api/canvases/${canvas.id}/sync-keys`, { name: 'Live' })).json()
  const send = (html: string) =>
    fetch(`${server.base}/ingest/${key.secret}`, {
      method: 'POST',
      body: JSON.stringify({ page: '/home', url: 'https://intranet.example', html }),
    })
  const html = `<html><head><style>@font-face{font-family:X;src:url(data:application/octet-stream;base64,${font.toString('base64')})}</style></head><body><img src="${image}"></body></html>`
  const first = await (await send(html)).json()
  expect(first.created).toBe(true)
  const current: Canvas = await (await owner.get('/api/canvases/' + canvas.id)).json()
  const saved = current.frames.find((frame) => frame.id === first.frameId)!
  expect(saved.html).not.toContain(';base64,')
  expect(saved.html).toContain('.woff2')
  expect(saved.html).toContain('.png')
  expect(saved.html).toContain('doop-sync-page')
  expect(await (await send(html)).json()).toMatchObject({ frameId: first.frameId, unchanged: true })
  expect((await send('<img src="data:video/mp4;base64,AAAA">')).status).toBe(422)
})
