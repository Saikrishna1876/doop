// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Frame } from '../shared/types'
import { api, ApiError } from '../src/lib/api'
import { clearHistory, redo, trackSave, undo } from '../src/lib/history'
import { rotateBy, saveFramesHtml } from '../src/lib/actions/edits'
import { commitFrameEdit, commitVersionedFrame } from '../src/lib/frameMutations'
import { saveFrameHtml, setFramesHidden, setFramesLocked } from '../src/lib/layerEdits'
import { useStore } from '../src/lib/store'
import { noteTheirSave } from '../src/lib/theirSaves'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

const a: Frame = {
  id: 'a',
  canvasId: 'c',
  name: 'A',
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  html: '<p>A</p>',
  createdAt: 1,
  updatedAt: 10,
  updatedBy: 'Tester',
}
const b: Frame = { ...a, id: 'b', name: 'B', html: '<p>B</p>' }
const current = (id: string) => useStore.getState().canvas?.frames.find((frame) => frame.id === id)
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))
function pendingSave() {
  let resolve!: (saved: Frame) => void
  let reject!: (error: Error) => void
  const save = new Promise<Frame>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { save, resolve, reject }
}

beforeEach(() => {
  clearHistory()
  useStore.getState().setCanvas({ id: 'c', name: 'Canvas', frames: [a, b], createdAt: 1, updatedAt: 1 })
  useStore.getState().selectMany(['a', 'b'])
  useStore.setState({ notice: null })
  vi.spyOn(api, 'updateFrame').mockImplementation(async (id, patch) => ({ ...current(id)!, ...patch }))
})
afterEach(() => {
  vi.restoreAllMocks()
})

it('restores Hug on undo and Fixed on redo after a size preset', async () => {
  useStore.getState().patchFrameLocal(a.id, { heightMode: 'hug' })
  commitFrameEdit(a.id, current(a.id)!, { width: 390, height: 844 })
  expect(current(a.id)?.heightMode).toBe('fixed')
  await undo()
  expect(current(a.id)).toMatchObject({ width: 100, height: 100, heightMode: 'hug' })
  await redo()
  expect(current(a.id)).toMatchObject({ width: 390, height: 844, heightMode: 'fixed' })
})

it.each(['rotate', 'replace all'])('waits for every %s write when one fails before undo', async (command) => {
  const slow = pendingSave()
  const update = vi.mocked(api.updateFrame)
  update
    .mockRejectedValueOnce(new ApiError(409, JSON.stringify({ error: 'Save refused' })))
    .mockReturnValueOnce(slow.save)
  const published: Frame[][] = []
  const unsubscribe = useStore.subscribe((s, prev) => {
    if (s.canvas && s.canvas.frames !== prev.canvas?.frames) published.push(s.canvas.frames)
  })
  if (command === 'rotate') rotateBy(90)
  else saveFramesHtml([a, b].map((frame) => ({ frame, html: '<p>new</p>' })))
  unsubscribe()
  const pending = undo()
  await tick()
  const beforeRelease = update.mock.calls.length
  const optimistic = current('b')!
  slow.resolve(optimistic)
  await pending
  expect(published).toHaveLength(1)
  expect(useStore.getState().notice?.text).toBe('Save refused')
  expect(beforeRelease).toBe(2)
  expect(update).toHaveBeenCalledTimes(4)
  expect(optimistic).toMatchObject(command === 'rotate' ? { rotation: 90 } : { html: '<p>new</p>' })
  expect(current('b')).toMatchObject(command === 'rotate' ? { rotation: 0 } : { html: b.html })
  await redo()
  expect(update).toHaveBeenCalledTimes(6)
})

it('keeps newer local HTML and reports a rejected layer edit', async () => {
  const slow = pendingSave()
  vi.mocked(api.updateFrame).mockReturnValueOnce(slow.save)
  saveFrameHtml(a, '<p>first</p>')
  commitFrameEdit(a.id, current('a')!, { html: '<p>second</p>' })
  slow.reject(new Error('Offline'))
  await tick()
  expect(current('a')?.html).toBe('<p>second</p>')
  expect(useStore.getState().notice?.text).toBeTruthy()
  await undo()
  expect(current('a')?.html).toBe('<p>first</p>')
})

it.each(['locked', 'hidden'] as const)(
  'reverts only the refused %s toggle and excludes it from undo and redo',
  async (key) => {
    const update = vi.mocked(api.updateFrame).mockRejectedValueOnce(new Error('Offline'))
    if (key === 'locked') setFramesLocked([a, b], true)
    else setFramesHidden([a, b], true)
    await tick()
    expect(current('a')?.[key]).toBe(false)
    expect(current('b')?.[key]).toBe(true)
    await undo()
    expect(current('b')?.[key]).toBe(false)
    await redo()
    expect(current('b')?.[key]).toBe(true)
    expect(update.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'b', 'b'])
  },
)

for (const key of ['hidden', 'locked'] as const) {
  it.each(['newer', 'older'])(
    `restores the original ${key} value when the %s toggle fails first and both fail`,
    async (order) => {
      const first = pendingSave()
      const second = pendingSave()
      vi.mocked(api.updateFrame).mockReturnValueOnce(first.save).mockReturnValueOnce(second.save)
      const toggle = key === 'hidden' ? setFramesHidden : setFramesLocked
      toggle([a], true)
      toggle([current('a')!], false)
      for (const request of order === 'newer' ? [second, first] : [first, second]) {
        request.reject(new Error('Offline'))
        await tick()
      }
      expect(current('a')?.[key]).toBe(false)
      await undo()
      await redo()
      expect(api.updateFrame).toHaveBeenCalledTimes(2)
    },
  )
}

it('keeps a successful hide when the overlapping show and hide both fail', async () => {
  const first = pendingSave()
  const second = pendingSave()
  const third = pendingSave()
  vi.mocked(api.updateFrame)
    .mockReturnValueOnce(first.save)
    .mockReturnValueOnce(second.save)
    .mockReturnValueOnce(third.save)
  setFramesHidden([a], true)
  setFramesHidden([current('a')!], false)
  setFramesHidden([current('a')!], true)
  third.reject(new Error('Offline'))
  await tick()
  first.resolve({ ...a, hidden: true })
  second.reject(new Error('Offline'))
  await tick()
  expect(current('a')?.hidden).toBe(true)
  await undo()
  expect(current('a')?.hidden).toBe(false)
  await undo()
  expect(api.updateFrame).toHaveBeenCalledTimes(4)
})

it('does not undo a successful show back to a rejected hide', async () => {
  const first = pendingSave()
  vi.mocked(api.updateFrame).mockReturnValueOnce(first.save)
  setFramesHidden([a], true)
  setFramesHidden([current('a')!], false)
  await tick()
  first.reject(new Error('Offline'))
  await undo()
  expect(current('a')?.hidden).toBe(false)
  expect(api.updateFrame).toHaveBeenCalledTimes(2)
})

it('keeps a successful show undoable after a teammate hides the frame and our earlier hide fails', async () => {
  const hide = pendingSave()
  const show = pendingSave()
  vi.mocked(api.updateFrame).mockReturnValueOnce(hide.save).mockReturnValueOnce(show.save)
  const frame = { ...b, id: 'shared' }
  useStore.getState().upsertFrame(frame)
  setFramesHidden([frame], true)
  setFramesHidden([current(frame.id)!], false)
  const theirs = { ...frame, hidden: true, updatedAt: frame.updatedAt + 1 }
  useStore.getState().upsertFrame(theirs)
  noteTheirSave(theirs)
  const ours = { ...frame, hidden: false, updatedAt: theirs.updatedAt + 1 }
  show.resolve(ours)
  await tick()
  useStore.getState().upsertFrame(ours)
  hide.reject(new Error('Offline'))
  await undo()
  expect(current(frame.id)?.hidden).toBe(true)
  await redo()
  expect(current(frame.id)?.hidden).toBe(false)
  expect(api.updateFrame).toHaveBeenCalledTimes(4)
})

for (const key of ['hidden', 'locked'] as const) {
  it.each(['before', 'after'])(`keeps ${key} undo when a later rename arrives %s our save response`, async (order) => {
    const first = pendingSave()
    const second = pendingSave()
    vi.mocked(api.updateFrame).mockReturnValueOnce(first.save).mockReturnValueOnce(second.save)
    const frame = { ...a, id: key + order }
    useStore.getState().upsertFrame(frame)
    const toggle = key === 'hidden' ? setFramesHidden : setFramesLocked
    toggle([frame], true)
    toggle([current(frame.id)!], false)
    const theirs = { ...frame, [key]: true, updatedAt: 11 }
    const ours = { ...frame, [key]: false, updatedAt: 12 }
    const renamed = { ...ours, name: 'Renamed', updatedAt: 13 }
    useStore.getState().upsertFrame(theirs)
    noteTheirSave(theirs)
    useStore.getState().upsertFrame(ours)
    if (order === 'after') second.resolve(ours)
    await tick()
    useStore.getState().upsertFrame(renamed)
    noteTheirSave(renamed)
    if (order === 'before') second.resolve(ours)
    first.reject(new Error('Offline'))
    await undo()
    expect(current(frame.id)).toMatchObject({ name: 'Renamed', [key]: true })
    await redo()
    expect(current(frame.id)).toMatchObject({ name: 'Renamed', [key]: false })
    expect(api.updateFrame).toHaveBeenCalledTimes(4)
  })
}

it.each(['hidden', 'locked'] as const)('ignores a teammate rename when pruning a redundant %s toggle', async (key) => {
  const first = pendingSave()
  const second = pendingSave()
  vi.mocked(api.updateFrame).mockReturnValueOnce(first.save).mockReturnValueOnce(second.save)
  const frame = { ...a, id: 'rename-' + key }
  useStore.getState().upsertFrame(frame)
  const toggle = key === 'hidden' ? setFramesHidden : setFramesLocked
  toggle([frame], true)
  toggle([current(frame.id)!], false)
  const renamed = { ...frame, name: 'Renamed', updatedAt: frame.updatedAt + 1 }
  useStore.getState().upsertFrame(renamed)
  noteTheirSave(renamed)
  const ours = { ...renamed, [key]: false, updatedAt: renamed.updatedAt + 1 }
  second.resolve(ours)
  await tick()
  useStore.getState().upsertFrame(ours)
  first.reject(new Error('Offline'))
  await undo()
  expect(current(frame.id)).toMatchObject({ name: 'Renamed', [key]: false })
  await redo()
  expect(api.updateFrame).toHaveBeenCalledTimes(2)
})

it('does not let an old refusal undo a newer toggle back to the same value', async () => {
  const slow = pendingSave()
  vi.mocked(api.updateFrame).mockReturnValueOnce(slow.save)
  setFramesHidden([a], true)
  setFramesHidden([current('a')!], false)
  setFramesHidden([current('a')!], true)
  slow.reject(new Error('Offline'))
  await tick()
  expect(current('a')?.hidden).toBe(true)
  expect(useStore.getState().notice).toBeNull()
})

it('preserves a lock confirmed by the room while the local request was pending', async () => {
  const slow = pendingSave()
  vi.mocked(api.updateFrame).mockReturnValueOnce(slow.save)
  setFramesLocked([a], true)
  useStore.getState().upsertFrame({ ...a, locked: true, updatedAt: a.updatedAt + 1 })
  slow.reject(new Error('Offline'))
  await undo()
  expect(current('a')?.locked).toBe(true)
  expect(api.updateFrame).toHaveBeenCalledTimes(1)
})

it('waits for a fallback save started by a tracked operation', async () => {
  const first = pendingSave()
  const slow = pendingSave()
  vi.mocked(api.updateFrame).mockReturnValueOnce(slow.save)
  trackSave(first.save.then(() => commitFrameEdit(a.id, a, { x: 10 })))
  const pending = undo()
  await tick()
  first.resolve(a)
  await tick()
  const beforeRelease = vi.mocked(api.updateFrame).mock.calls.length
  slow.resolve({ ...a, x: 10 })
  await pending
  expect(beforeRelease).toBe(1)
  expect(current('a')?.x).toBe(0)
})

it('ignores a conflict from an earlier visit to the same canvas', async () => {
  const slow = pendingSave()
  vi.mocked(api.updateFrame).mockReturnValueOnce(slow.save)
  const save = commitVersionedFrame(a, { x: 12 })
  clearHistory()
  slow.reject(new ApiError(409, JSON.stringify({ frame: { ...a, x: 40, updatedAt: 11 } })))
  await expect(save).rejects.toMatchObject({ status: 409 })
  expect(current('a')?.x).toBe(0)
})

it('does not consume a new canvas history when a pending undo resumes', async () => {
  const slow = pendingSave()
  trackSave(slow.save)
  const pending = undo()
  await tick()
  clearHistory()
  commitFrameEdit(a.id, a, { x: 10 })
  slow.resolve(a)
  await pending
  expect(current('a')?.x).toBe(10)
  await undo()
  expect(current('a')?.x).toBe(0)
})
