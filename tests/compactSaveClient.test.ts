// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SEND_WHOLE, htmlEdit } from '../shared/compactSave.ts'
import type { MappedText } from '../shared/frameMap.ts'
import type { Canvas, Frame } from '../shared/types.ts'
import { ApiError, api } from '../src/lib/api.ts'
import { editorSession } from '../src/lib/editorSession.ts'
import { useStore } from '../src/lib/store.ts'

/* How the browser saves a frame it holds the references of (src/lib/api.ts `patchFrame`),
   with the server played by the test. */

const reference = '<doop-use component="ctag000001" id="abc123"></doop-use>'
const instance = '<b data-doop-instance="ctag000001" data-doop-id="abc123">New</b>'
const held: MappedText = {
  source: `<p>one</p>${reference}`,
  view: `<p>one</p>${instance}`,
  spans: [{ start: 10, end: 10 + reference.length, viewStart: 10, viewEnd: 10 + instance.length }],
}
const edited = held.view.replace('one', 'two')
const frame = { id: 'frame-1', canvasId: 'canvas-1', name: 'Hero', html: held.view, updatedAt: 5 } as Frame

let bodies: Record<string, unknown>[]
let answers: (() => Response)[]

beforeEach(() => {
  bodies = []
  useStore.setState({ canvas: { id: 'canvas-1', name: 'C', frames: [frame] } as unknown as Canvas })
  editorSession().references.set(frame.id, held)
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    bodies.push(JSON.parse(init.body as string))
    return answers.shift()!()
  })
})
afterEach(() => {
  vi.unstubAllGlobals()
  editorSession().dispose()
  useStore.setState({ canvas: null })
})

const { html: _html, ...meta } = frame

it('sends the instances an edit left alone as their references', async () => {
  const stored = edited.replace('<p>', '<p data-doop-id="xyz789">')
  answers = [() => Response.json({ ...meta, updatedAt: 6, htmlEdit: htmlEdit(edited, stored) })]
  const saved = await api.updateFrame(frame.id, { html: edited }, 5)
  expect(bodies).toHaveLength(1)
  expect(bodies[0]).toMatchObject({
    html: `<p>two</p>${reference}`,
    compact: { length: edited.length, checksum: expect.any(Number) },
    expectedUpdatedAt: 5,
  })
  expect(saved).toEqual({ ...meta, updatedAt: 6, html: stored })
})

it('sends the document itself when the server asks for it, and from then on', async () => {
  const whole = () => Response.json({ ...frame, html: edited })
  answers = [() => Response.json({ error: SEND_WHOLE }, { status: 422 }), whole, whole]
  expect((await api.updateFrame(frame.id, { html: edited })).html).toBe(edited)
  await api.updateFrame(frame.id, { html: edited })
  expect(bodies.map(({ html, compact }) => [html, !!compact])).toEqual([
    [`<p>two</p>${reference}`, true],
    [edited, false],
    [edited, false],
  ])
})

it('takes a full answer, and leaves any other refusal to the caller', async () => {
  answers = [
    () => Response.json({ ...frame, html: edited }),
    () => Response.json({ error: 'changed', frame }, { status: 409 }),
  ]
  expect((await api.updateFrame(frame.id, { html: edited })).html).toBe(edited)
  await expect(api.updateFrame(frame.id, { html: edited })).rejects.toBeInstanceOf(ApiError)
  expect(bodies).toHaveLength(2)
})
