// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Frame } from '../shared/types'
import { DEFAULT_FRAME_STATUSES } from '../shared/frameStatuses'
import { setFramesStatus } from '../src/lib/frameApproval'
import { api } from '../src/lib/api'
import { queueDrawingSave } from '../src/lib/drawing'
import { editorSession, openEditorSession } from '../src/lib/editorSession'
import { commitFrameEdit, commitVersionedFrame } from '../src/lib/frameMutations'
import { redo, trackSave, undo } from '../src/lib/history'
import { setFramesHidden } from '../src/lib/layerEdits'
import { useStore } from '../src/lib/store'
import { noteTheirSave, savedByOthersSince, watchFrameFlags } from '../src/lib/theirSaves'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

function visit(canvasId: string) {
  const frame: Frame = {
    id: 'f',
    canvasId,
    name: 'Frame',
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    html: '<p>Hi</p>',
    createdAt: 1,
    updatedAt: 1,
    updatedBy: 'Tester',
  }
  openEditorSession(canvasId)
  useStore.getState().setCanvas({ id: canvasId, name: canvasId, frames: [frame], createdAt: 1, updatedAt: 1 })
  useStore.setState({ notice: null })
  return frame
}

const live = () => useStore.getState().canvas!.frames[0]!
const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  vi.spyOn(api, 'updateFrame').mockImplementation(async (_, patch) => ({ ...live(), ...patch }))
})

afterEach(() => {
  editorSession().dispose()
  vi.restoreAllMocks()
})

const approved = DEFAULT_FRAME_STATUSES.find((status) => status.category === 'approved')!

it('ignores a late status reply and stops sending the batch after reopening the canvas', async () => {
  const frame = visit('same')
  const slow = deferred<Frame>()
  const save = vi.spyOn(api, 'setFrameStatus').mockReturnValue(slow.promise)
  const pending = setFramesStatus([frame, { ...frame, id: 'second' }], approved)
  visit('same')
  slow.resolve({ ...frame, updatedAt: 2 })
  await pending
  expect(live().updatedAt).toBe(1)
  expect(save).toHaveBeenCalledTimes(1)
})

it('keeps a failed status change out of a later visit’s notices', async () => {
  const frame = visit('first')
  const slow = deferred<Frame>()
  vi.spyOn(api, 'setFrameStatus').mockReturnValueOnce(slow.promise)
  const pending = setFramesStatus([frame], approved)
  visit('second')
  slow.reject(new Error('Offline'))
  await pending
  expect(useStore.getState().notice).toBeNull()
})

it('waits for the entire status batch before undoing in the submitting visit', async () => {
  const frame = visit('same')
  commitFrameEdit(frame.id, frame, { x: 12 })
  await tick()
  const slow = deferred<Frame>()
  const save = vi.spyOn(api, 'setFrameStatus').mockResolvedValueOnce(frame).mockReturnValueOnce(slow.promise)
  const second = { ...frame, id: 'second' }
  const pending = setFramesStatus([frame, second], approved)
  const undoing = undo()
  await tick()
  expect(save).toHaveBeenCalledTimes(2)
  expect(live().x).toBe(12)
  slow.resolve(second)
  await Promise.all([pending, undoing])
  expect(live().x).toBe(0)
})

it('can undo on another canvas while an earlier save and undo are stalled', async () => {
  visit('first')
  const slow = deferred<void>()
  trackSave(slow.promise)
  const pending = undo()
  await tick()
  const second = visit('second')
  commitFrameEdit(second.id, second, { x: 12 })
  await undo()
  expect(live().x).toBe(0)
  slow.resolve()
  await pending
  await redo()
  expect(live().x).toBe(12)
})

it('does not roll back a later visit when undo fails after navigation', async () => {
  const first = visit('same')
  commitFrameEdit(first.id, first, { x: 10 })
  const slow = deferred<Frame>()
  vi.mocked(api.updateFrame).mockReturnValueOnce(slow.promise)
  const pending = undo()
  await tick()
  expect(api.updateFrame).toHaveBeenCalledTimes(2)
  const next = visit('same')
  commitFrameEdit(next.id, next, { x: 20 })
  slow.reject(new Error('Offline'))
  await pending
  expect(live().x).toBe(20)
  await undo()
  expect(live().x).toBe(0)
})

it('finishes submitted drawings without blocking or editing another canvas', async () => {
  const first = visit('same')
  const slow = deferred<void>()
  const blocked = queueDrawingSave('same', () => slow.promise, 'old')
  const queued = queueDrawingSave(
    'same',
    async (session) => {
      await commitVersionedFrame(first, { x: 17 }, session)
      throw new Error('Old failure')
    },
    'old',
  )
  visit('other')
  const draw = vi.fn(async () => {})
  await queueDrawingSave('other', draw, 'new')
  expect(draw).toHaveBeenCalledOnce()
  expect(api.updateFrame).not.toHaveBeenCalled()
  slow.resolve()
  await Promise.all([blocked, queued])
  await undo()
  expect(api.updateFrame).toHaveBeenCalledTimes(1)
  expect(live().x).toBe(0)
  expect(useStore.getState().notice).toBeNull()
})

it('releases flag observations on disposal while a toggle is still pending', async () => {
  const first = visit('same')
  const old = editorSession()
  const slow = deferred<Frame>()
  vi.mocked(api.updateFrame).mockReturnValueOnce(slow.promise)
  setFramesHidden([first], true)
  const watcher = watchFrameFlags(first.id)
  noteTheirSave({ ...first, hidden: true, updatedAt: 2 })
  expect(watcher.between(1, 3)?.hidden).toBe(true)
  const next = visit('same')
  expect(savedByOthersSince(next.id, 1)).toBe(false)
  const current = watchFrameFlags(next.id)
  old.dispose()
  noteTheirSave({ ...next, hidden: true, updatedAt: 3 })
  expect(watcher.between(1, 4)).toBeUndefined()
  expect(current.between(1, 4)?.hidden).toBe(true)
  slow.reject(new Error('Offline'))
  await tick()
  expect(useStore.getState().notice).toBeNull()
  current.stop()
})

it('orders drawings across a revisit without waiting for them on unrelated undo', async () => {
  visit('same')
  const slow = deferred<void>()
  const order: string[] = []
  const first = queueDrawingSave('same', () => slow.promise, 'first')
  const second = queueDrawingSave(
    'same',
    async () => {
      order.push('second')
    },
    'second',
  )
  const frame = visit('same')
  commitFrameEdit(frame.id, frame, { x: 10 })
  await undo()
  expect(live().x).toBe(0)
  const third = queueDrawingSave(
    'same',
    async () => {
      order.push('third')
    },
    'third',
  )
  await tick()
  const early = [...order]
  slow.resolve()
  await Promise.all([first, second, third])
  expect(early).toEqual([])
  expect(order).toEqual(['second', 'third'])
})
