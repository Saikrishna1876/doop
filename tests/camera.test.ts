import { afterEach, describe, expect, it } from 'vitest'
import { useCamera } from '../src/lib/camera'
import { useStore } from '../src/lib/store'
import type { Canvas, Presence } from '../shared/types'

/* The camera lives in its own store (src/lib/camera.ts): a pan or zoom step must not wake the thousands of
   useStore selectors a large canvas mounts, and the canvas store's rules for it (a move of our own ends a follow, a
   page switch starts the new page at the origin) still hold. */

const peer: Presence = { clientId: 'p1', name: 'Ada', color: '#123', kind: 'user' }

function wakes(store: { subscribe: (listener: () => void) => () => void }, act: () => void): number {
  let woken = 0
  const unsubscribe = store.subscribe(() => woken++)
  act()
  unsubscribe()
  return woken
}

afterEach(() => useStore.getState().setFollowing(null))

describe('the camera store', () => {
  it('takes a camera step without waking the canvas store', () => {
    const s = useStore.getState()
    expect(wakes(useStore, () => s.setViewport({ x: 10, y: 20, zoom: 2 }))).toBe(0)
    expect(wakes(useStore, () => s.setViewportFollowing({ x: 11, y: 21, zoom: 2 }))).toBe(0)
    expect(useCamera.getState().viewport).toEqual({ x: 11, y: 21, zoom: 2 })
  })

  it('ends a follow on a move of our own, and keeps it for the follow loop', () => {
    const s = useStore.getState()
    s.setPresences([peer])
    s.setFollowing('p1')
    s.setViewportFollowing({ x: 1, y: 2, zoom: 1 })
    expect(useStore.getState().following).toBe('p1')
    expect(wakes(useCamera, () => s.setViewport({ x: 3, y: 4, zoom: 1 }))).toBe(1)
    expect(useStore.getState().following).toBeNull()
  })

  it('resets on a page switch, after the page has changed', () => {
    const s = useStore.getState()
    s.setCanvas({
      id: 'camera',
      name: 'c',
      frames: [],
      pages: [
        { id: 'p1', name: 'One' },
        { id: 'p2', name: 'Two' },
      ],
    } as unknown as Canvas)
    s.setActivePage('p1')
    s.setViewport({ x: 50, y: 60, zoom: 3 })
    /* what a subscriber sees as the page changes: the outgoing page's camera, which the Stage keeps */
    let seen: unknown = null
    const unsubscribe = useStore.subscribe((now, prev) => {
      if (now.activePageId !== prev.activePageId) seen = useCamera.getState().viewport
    })
    s.setActivePage('p2')
    unsubscribe()
    expect(seen).toEqual({ x: 50, y: 60, zoom: 3 })
    expect(useCamera.getState().viewport).toEqual({ x: 0, y: 0, zoom: 1 })
  })
})
