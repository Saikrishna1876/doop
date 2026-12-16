// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ActivityItem, Canvas } from '../shared/types'

/**
 * The Activity tab reads its lines when it is shown. A read that fails is asked again while
 * the tab stays open, and a rejoin while a read is on its way starts another, since the first
 * one's answer belongs to the join before.
 */

const mocks = vi.hoisted(() => ({ canvasActivity: vi.fn<(canvasId: string) => Promise<ActivityItem[]>>() }))
vi.mock('../src/lib/api', () => ({
  api: { canvasActivity: mocks.canvasActivity },
  ApiError: class ApiError extends Error {},
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/lib/auth', () => ({ authClient: { useSession: () => ({ data: { user: { id: 'alice' } } }) } }))
vi.mock('../src/components/ChatPanel', () => ({ ChatPanel: () => null }))
vi.mock('../src/components/MemoryPanel', () => ({ MemoryPanel: () => null }))

const { useStore } = await import('../src/lib/store')
const { ActivityList } = await import('../src/components/ActivityPanel')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const line = (id: string, message: string): ActivityItem => ({
  id,
  actorName: 'Ana',
  actorKind: 'user',
  actorColor: '#2743ee',
  message,
  at: 1,
})

let root: Root
let host: HTMLElement

beforeEach(() => {
  vi.useFakeTimers()
  mocks.canvasActivity.mockReset()
  useStore.setState({ canvas: { id: 'c1', name: 'Canvas', frames: [] } as unknown as Canvas })
  useStore.getState().resetActivity()
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

async function show() {
  await act(async () => {
    root.render(<ActivityList />)
    await Promise.resolve()
  })
}

describe('the Activity tab', () => {
  it('asks again after a read that failed', async () => {
    mocks.canvasActivity.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([line('a', 'renamed Home')])
    await show()
    expect(mocks.canvasActivity).toHaveBeenCalledTimes(1)
    await act(() => vi.advanceTimersByTimeAsync(3000))
    expect(mocks.canvasActivity).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('renamed Home')
  })

  it('reads again for a rejoin that came while a read was on its way', async () => {
    let answerFirst: (items: ActivityItem[]) => void = () => {}
    mocks.canvasActivity
      .mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
      .mockResolvedValueOnce([line('b', 'added Pricing')])
    await show()
    await act(async () => {
      useStore.getState().resetActivity()
      await Promise.resolve()
    })
    expect(mocks.canvasActivity).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain('added Pricing')
    await act(async () => {
      answerFirst([line('old', 'from the join before')])
      await Promise.resolve()
    })
    expect(host.textContent).not.toContain('from the join before')
  })
})
