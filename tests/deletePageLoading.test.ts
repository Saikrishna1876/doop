// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from 'vitest'
import type { Frame, WireCanvas } from '../shared/types'

/* A frame selected on a page this browser has not read yet (from Activity or
   a comment, while the page loads) holds a blank copy here. Deleting it waits
   for the page, so undo brings back the real design; copying it copies
   nothing rather than the blank copy. A duplicated page is such a page too:
   its frames are answered without their HTML. */

const api = vi.hoisted(() => ({
  deleteFrame: vi.fn(),
  createFrame: vi.fn(),
  setPages: vi.fn(),
  duplicatePage: vi.fn(),
}))
vi.mock('../src/lib/api', () => ({ api, ApiError: class extends Error {} }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
const { useStore } = await import('../src/lib/store')
const { clearHistory, deleteFramesTracked, replaceFramesTracked, redo, undo } = await import('../src/lib/history')
const { copyFrames } = await import('../src/lib/frameClipboard')
const { duplicatePage } = await import('../src/lib/pageEdits')

const frame: Frame = {
  id: 'f',
  canvasId: 'c',
  pageId: 'second',
  name: 'Card',
  x: 0,
  y: 0,
  width: 200,
  height: 100,
  html: '<p>The actual design</p>',
  createdAt: 1,
  updatedAt: 10,
  updatedBy: 'Ada',
}
const { html: _html, ...meta } = frame
const wire: WireCanvas = {
  id: 'c',
  name: 'Canvas',
  pages: [
    { id: 'first', name: 'Main' },
    { id: 'second', name: 'Exploration' },
  ],
  frames: [meta],
  createdAt: 1,
  updatedAt: 10,
}

beforeEach(() => {
  vi.clearAllMocks()
  clearHistory()
  localStorage.clear()
  useStore.getState().setCanvas(null)
  /* the room's init carried the first page only */
  useStore.getState().setCanvas(wire, ['first'])
  api.deleteFrame.mockResolvedValue({ ok: true })
  api.createFrame.mockImplementation(async (_canvasId: string, input: Partial<Frame>) => ({
    ...frame,
    ...input,
    id: 'f2',
  }))
})

const stored = () => useStore.getState().canvas!.frames.find((f) => f.id === 'f')!

it('deletes a frame whose page is loading once the page is here, so undo brings the design back', async () => {
  deleteFramesTracked([stored()])
  expect(api.deleteFrame).not.toHaveBeenCalled()

  useStore.getState().setPageFrames('second', [frame])
  await vi.waitFor(() => expect(api.deleteFrame).toHaveBeenCalledWith('f'))
  useStore.getState().removeFrame('f')

  await undo()
  expect(api.createFrame).toHaveBeenCalledWith('c', expect.objectContaining({ html: '<p>The actual design</p>' }))
})

it('copies nothing of a frame whose page is loading', () => {
  expect(copyFrames([stored()])).toBe(false)
  expect(localStorage.getItem('doop:frame-clipboard')).toBeNull()

  useStore.getState().setPageFrames('second', [frame])
  expect(copyFrames([stored()])).toBe(true)
})

it('keeps the original frame as the only copy when a delete is refused and the user presses Undo', async () => {
  useStore.getState().setPageFrames('second', [frame])
  api.deleteFrame.mockRejectedValueOnce(new Error('Forbidden'))
  deleteFramesTracked([stored()])
  await undo()
  expect(useStore.getState().canvas!.frames.map((f) => f.id)).toEqual(['f'])
  expect(api.createFrame).not.toHaveBeenCalled()
  expect(useStore.getState().notice).toBeTruthy()
})

it('only recreates the successful part of a group delete', async () => {
  const other = { ...frame, id: 'other', name: 'Other' }
  useStore.getState().setPageFrames('second', [frame, other])
  api.deleteFrame.mockRejectedValueOnce(new Error('Forbidden'))
  deleteFramesTracked([frame, other])
  await undo()
  expect(api.createFrame).toHaveBeenCalledTimes(1)
  expect(api.createFrame).toHaveBeenCalledWith('c', expect.objectContaining({ name: 'Other' }))
})

it('undo of a refused replacement removes the copy without duplicating the target', async () => {
  const copy = { ...frame, id: 'copy' }
  useStore.getState().setPageFrames('second', [frame, copy])
  api.deleteFrame.mockRejectedValueOnce(new Error('Conflict'))
  replaceFramesTracked([{ target: frame, created: [copy] }])
  await undo()
  expect(api.deleteFrame.mock.calls).toEqual([['f', 10], ['copy']])
  expect(api.createFrame).not.toHaveBeenCalled()
})

it('waits for a pending delete before undo recreates the frame', async () => {
  useStore.getState().setPageFrames('second', [frame])
  let finish!: () => void
  const pending = new Promise<{ ok: true }>((resolve) => {
    finish = () => resolve({ ok: true })
  })
  api.deleteFrame.mockReturnValueOnce(pending)
  deleteFramesTracked([stored()])
  expect(api.deleteFrame).toHaveBeenCalledTimes(1)
  const step = undo()
  await new Promise<void>((resolve) => setTimeout(resolve, 0))
  const early = api.createFrame.mock.calls.length
  useStore.getState().removeFrame(frame.id)
  finish()
  await step
  expect(early).toBe(0)
  expect(api.createFrame).toHaveBeenCalledTimes(1)
})

it('undoes a duplicated page once it has read it, so redo brings the designs back', async () => {
  useStore.getState().setPageFrames('second', [frame])
  const page = { id: 'copy', name: 'Exploration copy' }
  const pages = useStore.getState().canvas!.pages!
  const copied = { ...meta, id: 'copied', pageId: 'copy' }
  const theirs = { ...meta, id: 'theirs', pageId: 'copy' }
  api.setPages.mockImplementation(async (_canvasId: string, next: unknown) => next)
  api.duplicatePage.mockResolvedValue({ page, pages: [...pages, page], frames: [copied, theirs] })
  await duplicatePage(useStore.getState().canvas!, 'second')
  expect(useStore.getState().stalePages.copy).toBe(true)
  /* a collaborator deletes one before this browser has read the page */
  useStore.getState().removeFrame('theirs')

  const undone = undo()
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(api.deleteFrame).not.toHaveBeenCalledWith('copied')
  useStore.getState().setPageFrames('copy', [{ ...copied, html: frame.html }])
  await undone
  expect(api.deleteFrame).toHaveBeenCalledWith('copied')
  expect(useStore.getState().canvas!.pages).toEqual(pages)

  await redo()
  expect(api.createFrame).toHaveBeenCalledTimes(1)
  expect(api.createFrame).toHaveBeenCalledWith('c', expect.objectContaining({ pageId: 'copy', html: frame.html }))
})
