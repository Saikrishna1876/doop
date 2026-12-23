import { EventEmitter, once } from 'node:events'
import type { Response } from 'express'
import { expect, it } from 'vitest'
import { sendCanvas } from '../server/canvasJson.ts'
import type { Canvas, Frame } from '../shared/types.ts'

function slowClient() {
  const events = new EventEmitter()
  const ready = once(events, 'written')
  const res = Object.assign(events, {
    req: { method: 'GET', get: () => '1' },
    closed: false,
    chunks: [] as Uint8Array[],
    type() {},
    write(bytes: Uint8Array) {
      this.chunks.push(bytes)
      events.emit('written')
      return this.chunks.length > 1
    },
    end(tail: string) {
      this.chunks.push(Buffer.from(tail))
    },
    close() {
      this.closed = true
      events.emit('close')
    },
  })
  return { res, ready, response: res as unknown as Response }
}

it('waits for drain, releases disconnected readers and sends the original frame even after an edit', async () => {
  const html = '<p>' + 'large'.repeat(120_000) + '</p>'
  const frame = { id: 'original', name: 'First', canvasId: 'c', html } as Frame
  const canvas = { id: 'c', name: 'Canvas', frames: [frame] } as Canvas
  const a = slowClient()
  const b = slowClient()
  const first = sendCanvas(a.response, canvas)
  const second = sendCanvas(b.response, canvas)
  await Promise.all([a.ready, b.ready])
  const refused = {
    req: a.res.req,
    set() {
      return this
    },
    status(code: number) {
      return { json: () => code }
    },
  }
  expect(await sendCanvas(refused as unknown as Response, canvas)).toBe(503)
  b.res.close()
  await second
  expect(b.res.chunks).toHaveLength(1)

  const third = slowClient()
  const replacement = sendCanvas(third.response, canvas)
  await third.ready
  third.res.close()
  await replacement
  frame.html = 'edited'
  frame.name = 'Changed'
  expect(a.res.chunks).toHaveLength(1)
  a.res.emit('drain')
  await first
  const result = JSON.parse(Buffer.concat(a.res.chunks).toString()) as Canvas
  expect(result.frames).toEqual([{ id: 'original', canvasId: 'c', name: 'First', html }])
})
