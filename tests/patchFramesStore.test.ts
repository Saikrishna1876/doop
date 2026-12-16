// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { Canvas, Frame } from '../shared/types'
import type { SnapGuide } from '../src/lib/snap'
import { useStore } from '../src/lib/store'

/* A frame drag's step patches its whole group and sets the snap guides. Every store update has
   every subscriber on the canvas (each frame, each Layers row) check again, so the step is one
   update, not one per frame plus one for the guides. */

const frame = (id: string, x: number): Frame => ({
  id,
  canvasId: 'c',
  name: id,
  x,
  y: 0,
  width: 100,
  height: 100,
  html: '<!doctype html><html><body></body></html>',
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'Tester',
})

const GUIDE: SnapGuide = { axis: 'v', at: 300, from: 0, to: 100 }

let updates = 0
let unsubscribe = () => {}

beforeEach(() => {
  const canvas = { id: 'c', name: 'c', frames: [frame('a', 0), frame('b', 200), frame('c', 400)] } as Canvas
  useStore.setState({ canvas, snapGuides: [] })
  updates = 0
  unsubscribe = useStore.subscribe(() => updates++)
})

afterEach(() => unsubscribe())

const xs = () => useStore.getState().canvas!.frames.map((f) => [f.id, f.x])

describe('patchFramesLocal', () => {
  it('moves several frames and sets the guides in one update', () => {
    useStore.getState().patchFramesLocal({ a: { x: 10 }, b: { x: 210 } }, [GUIDE])
    expect(updates).toBe(1)
    expect(xs()).toEqual([
      ['a', 10],
      ['b', 210],
      ['c', 400],
    ])
    expect(useStore.getState().snapGuides).toEqual([GUIDE])
  })

  it('keeps the guides array when there were none and are none', () => {
    const before = useStore.getState().snapGuides
    useStore.getState().patchFramesLocal({ a: { x: 10 } }, [])
    expect(useStore.getState().snapGuides).toBe(before)
  })

  it('clears the guides a step before showed', () => {
    useStore.getState().patchFramesLocal({ a: { x: 10 } }, [GUIDE])
    useStore.getState().patchFramesLocal({ a: { x: 20 } }, [])
    expect(useStore.getState().snapGuides).toEqual([])
  })

  it('leaves the guides alone when none are given', () => {
    useStore.getState().setSnapGuides([GUIDE])
    useStore.getState().patchFrameLocal('a', { x: 10 })
    expect(useStore.getState().snapGuides).toEqual([GUIDE])
  })

  it('restacks the frames when a patch moves one in the stack', () => {
    useStore.getState().patchFramesLocal({ c: { z: -1 } })
    expect(useStore.getState().canvas!.frames.map((f) => f.id)).toEqual(['c', 'a', 'b'])
  })
})
