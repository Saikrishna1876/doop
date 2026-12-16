import { describe, expect, it } from 'vitest'
import { farOffscreen } from '../src/hooks/use-parked-frames'

const stage = { width: 1000, height: 800 }
const at = (x: number, y: number, zoom = 1) => ({ x, y, zoom })
const frame = { x: 0, y: 0, width: 400, height: 300 }

describe('farOffscreen', () => {
  it('keeps a frame on the stage and one within a stage of it', () => {
    expect(farOffscreen(frame, at(0, 0), stage)).toBe(false)
    /* right edge 1px inside the stage to the left */
    expect(farOffscreen(frame, at(-1399, 0), stage)).toBe(false)
    /* left edge exactly two stages to the right */
    expect(farOffscreen(frame, at(2000, 0), stage)).toBe(false)
    expect(farOffscreen(frame, at(0, 1600), stage)).toBe(false)
  })

  it('parks a frame more than a stage away on any side', () => {
    expect(farOffscreen(frame, at(-1401, 0), stage)).toBe(true)
    expect(farOffscreen(frame, at(2001, 0), stage)).toBe(true)
    expect(farOffscreen(frame, at(0, -1101), stage)).toBe(true)
    expect(farOffscreen(frame, at(0, 1601), stage)).toBe(true)
  })

  it('tells a frame off the stage at a reach of 0', () => {
    /* right edge 1px left of the stage: off it, though within a stage */
    expect(farOffscreen(frame, at(-401, 0), stage, 0, 0)).toBe(true)
    expect(farOffscreen(frame, at(-399, 0), stage, 0, 0)).toBe(false)
    expect(farOffscreen(frame, at(-401, 0), stage)).toBe(false)
  })

  it('measures in screen pixels at the camera zoom', () => {
    const far = { ...frame, x: 5000 }
    expect(farOffscreen(far, at(0, 0, 1), stage)).toBe(true)
    /* at 25% it starts at 1250px, less than a stage past the right edge */
    expect(farOffscreen(far, at(0, 0, 0.25), stage)).toBe(false)
  })

  it('counts a turned frame by the box it turns into', () => {
    /* a tall thin frame far to the left: turned a quarter, its far end reaches to within a stage */
    const tall = { x: -3000, y: -1600, width: 100, height: 4000 }
    expect(farOffscreen(tall, at(0, 0), stage)).toBe(true)
    expect(farOffscreen({ ...tall, rotation: 90 }, at(0, 0), stage)).toBe(false)
  })
  it('counts what a frame paints past its box', () => {
    /* a 100px shape whose stroke reaches 1000px past it, at 16x: its box ends 1600px left of the stage */
    const shape = { x: -200, y: 0, width: 100, height: 100 }
    const zoomed = at(0, 0, 16)
    expect(farOffscreen(shape, zoomed, stage)).toBe(true)
    expect(farOffscreen(shape, zoomed, stage, 1000)).toBe(false)
  })
  it('turns the strokes with the shape', () => {
    /* centred 2400px left of the stage at 16x, a shape is far while it reaches less than 1400px (87.5 design px)
       towards it. Turned 45 degrees with a 14px bleed it reaches (100 + 28) / 2 * sqrt(2) = 90.5: in. Counting the
       bleed after the turn would make it 50 * sqrt(2) + 14 = 84.7: wrongly far. */
    const shape = { x: -200, y: 0, width: 100, height: 100, rotation: 45 }
    expect(farOffscreen(shape, at(0, 0, 16), stage, 14)).toBe(false)
    expect(farOffscreen(shape, at(0, 0, 16), stage, 10)).toBe(true)
    expect(farOffscreen({ ...shape, rotation: 0 }, at(0, 0, 16), stage, 14)).toBe(true)
  })
})
