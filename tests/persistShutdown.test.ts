import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { AgentTask, Canvas, TaskFeedback } from '../shared/types.ts'

/*
 * A database a network away: every write lands only after its round trip, so at a shutdown
 * the background writes (a canvas row, a task, a feedback row) are still on their way, and a
 * write can fail (`failures`). `landed` holds each row as the database ends up with it.
 */
const pool = vi.hoisted(() => ({ landed: new Map<string, unknown>(), delay: 0, failures: 0 }))

vi.mock('../server/db/index.ts', () => {
  const send = (land: () => void) =>
    new Promise<void>((resolve, reject) =>
      setTimeout(() => {
        if (pool.failures > 0) {
          pool.failures--
          reject(new Error('connection reset'))
          return
        }
        land()
        resolve()
      }, pool.delay),
    )
  const db = {
    insert: () => ({
      values: (row: { id: string }) => ({
        onConflictDoUpdate: () => send(() => pool.landed.set(row.id, row)),
      }),
    }),
  }
  return { db }
})

const persist = await import('../server/db/persist.ts')

const canvas = (name: string) => ({ id: 'canvas-1', name, frames: [], createdAt: 1, updatedAt: 1 }) as unknown as Canvas

beforeEach(() => {
  pool.landed.clear()
  pool.delay = 0
  pool.failures = 0
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

it('retries a failed row write before the row’s next one, so the newest state lands, and counts it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers()
  pool.failures = 1
  persist.saveCanvas(canvas('Old'))
  persist.saveCanvas(canvas('New'))
  await vi.runAllTimersAsync()

  expect(pool.landed.get('canvas-1')).toMatchObject({ name: 'New' })
  expect(persist.writeFailureCounts()).toEqual({ canvases: { failed: 1, gaveUp: 0 } })
})

it('keeps a task whose write was given up counted as unsaved until a later write of it lands', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.useFakeTimers()
  const task = { id: 'task-lost', agentName: 'Ada', color: '#000', status: 'Stop', startedAt: 1 } as AgentTask
  /* the first try and its three retries all fail */
  pool.failures = 4
  persist.saveTask('canvas-lost', task)
  await vi.runAllTimersAsync()
  expect(pool.landed.has('task-lost')).toBe(false)
  /* its canvas's tasks must not be let go: memory has the only copy */
  expect(persist.taskWritesPending('canvas-lost')).toBe(true)
  expect(persist.lostTaskWrites('canvas-lost')).toEqual({ tasks: ['task-lost'], feedback: [] })
  /* and a reply to it still finds its canvas, though its row does not exist */
  expect(await persist.taskCanvasId('task-lost')).toBe('canvas-lost')
  persist.saveTask('canvas-lost', task)
  await vi.runAllTimersAsync()
  expect(pool.landed.has('task-lost')).toBe(true)
  expect(persist.taskWritesPending('canvas-lost')).toBe(false)
})

/* last: a module that has shut down stays drained */
it('waits at shutdown for the background writes still on their way, and counts them', async () => {
  pool.delay = 100
  persist.saveCanvas(canvas('Pins'))
  persist.saveTask('canvas-1', {
    id: 'task-1',
    agentName: 'Ada',
    color: '#000',
    status: 'done',
    startedAt: 1,
  } as AgentTask)
  persist.saveFeedback({ id: 'fb-1', taskId: 'task-1', canvasId: 'canvas-1', text: 'Nice', at: 1 } as TaskFeedback)

  const waiting = await persist.flush(() => undefined)

  expect([...pool.landed.keys()].sort()).toEqual(['canvas-1', 'fb-1', 'task-1'])
  expect(waiting).toEqual({ frames: 0, versions: 0, components: 0, background: 3, awaited: 0 })
})
