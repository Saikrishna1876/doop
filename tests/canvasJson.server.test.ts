import { expect, it } from 'vitest'
import { COMPOSES_HEADER } from '../shared/frameCompose.ts'
import type { Canvas } from '../shared/types.ts'
import { Client, sharedServer } from './harness.ts'

it('delivers a large multi-batch canvas as one JSON snapshot to both REST clients', async () => {
  const server = await sharedServer()
  const owner = await new Client(server).signUp('canvas-download@test.dev', 'Owner')
  const stranger = await new Client(server).signUp('canvas-download-stranger@test.dev', 'Stranger')
  const canvas: Canvas = await (await owner.post('/api/canvases', { name: 'Download "☃"' })).json()
  const path = '/api/canvases/' + canvas.id
  const tokens = await owner.post(path + '/tokens', { tokens: [{ name: '--brand', type: 'color', value: '#ff0000' }] })
  expect(tokens.status).toBe(200)
  const text = 'hello ☃ "world"\\ \n'.repeat(16_000)
  for (const name of ['First', 'Second', 'Third']) {
    const saved = await owner.post(path + '/frames', {
      name,
      html: '<p style="color:var(--brand)">' + name + text + '</p>',
    })
    expect(saved.status).toBe(200)
    await saved.text()
  }
  expect((await stranger.get(path)).status).toBe(403)
  const [legacy, source] = await Promise.all([
    owner.get(path),
    owner.req(path, { headers: { [COMPOSES_HEADER]: '1' } }),
  ])
  for (const response of [legacy, source]) {
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toMatch(/application\/json.*utf-8/i)
    expect(response.headers.get('transfer-encoding')).toBe('chunked')
    const data = (await response.json()) as Canvas & { role: string }
    expect(data).toMatchObject({ id: canvas.id, name: canvas.name, role: 'edit' })
    expect(data.frames.map((frame) => frame.name)).toEqual(['First', 'Second', 'Third'])
    for (const frame of data.frames) {
      expect(frame.html).toContain(frame.name + text)
      expect(frame.html.includes('--brand:#ff0000')).toBe(response === legacy)
    }
  }
}, 30_000)
