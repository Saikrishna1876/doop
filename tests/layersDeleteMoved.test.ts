// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type { Canvas, Frame } from '../shared/types'

/* The Layers rail keeps the frames it drew through a move, which changes no
   row (usePageFramesIgnoringBoxes), so a shape deleted from its row is handed
   over as it was before the move. Undo brings it back where it was when it
   went, not where the rail last drew it. */

const api = vi.hoisted(() => ({ deleteFrame: vi.fn(), createFrame: vi.fn() }))
vi.mock('../src/lib/api', () => ({ api, ApiError: class extends Error {} }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
const { useStore } = await import('../src/lib/store')
const { deleteLayers, standaloneSelector } = await import('../src/lib/layerEdits')
const { undo } = await import('../src/lib/history')

const shape: Frame = {
  id: 'shape',
  canvasId: 'c',
  name: 'Rectangle',
  x: 0,
  y: 0,
  width: 120,
  height: 80,
  html: '<!doctype html>\n<html><head></head><body data-doop-canvas-element="true"><div data-doop-drawing="rect"></div></body></html>',
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Ada',
}

it('brings a shape deleted from a row drawn before a move back where it was moved to', async () => {
  useStore.setState({ canvas: { id: 'c', name: 'Canvas', frames: [shape] } as Canvas })
  api.deleteFrame.mockResolvedValue({ ok: true })
  api.createFrame.mockImplementation(async (_canvasId: string, input: Partial<Frame>) => ({
    ...shape,
    ...input,
    id: 'shape2',
  }))
  const row = useStore.getState().canvas!.frames[0]!
  useStore.getState().patchFrameLocal('shape', { x: 300, y: 200 })

  expect(deleteLayers(row, [standaloneSelector(row)!])).toBe(true)
  useStore.getState().removeFrame('shape')
  await undo()

  expect(api.createFrame).toHaveBeenCalledWith('c', expect.objectContaining({ x: 300, y: 200 }))
})
