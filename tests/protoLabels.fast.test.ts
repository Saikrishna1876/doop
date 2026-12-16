import { describe, expect, it } from 'vitest'
import { layoutBadges, placeNode, type BadgeAnchor, type Rect } from '../src/lib/protoLabels'

/* The badge at zoom 1: 24px square, 20px right of its hotspot, its middle
   10px above the hotspot's, 4px kept between badges */
const METRICS = { size: 24, gap: 20, lift: 10, space: 4 }

const box = (x: number, y: number, width: number, height: number): Rect => ({ x, y, width, height })
const anchor = (b: Rect, text: string, column = 'f'): BadgeAnchor => ({ column, text, box: b })

const layout = (anchors: BadgeAnchor[], spots: Rect[] = anchors.map((a) => a.box)) =>
  layoutBadges(anchors, spots, METRICS)

const overlap = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.abs(a.x - b.x) < METRICS.size && Math.abs(a.y - b.y) < METRICS.size

describe('layoutBadges', () => {
  it('puts a badge just right of its hotspot, a little above its middle', () => {
    const back = anchor(box(100, 100, 80, 40), 'Back')
    expect(layout([back])).toEqual([{ x: 200, y: 98, anchors: [back] }])
  })

  it('gives side-by-side hotspots that say the same thing one badge, beside the rightmost', () => {
    /* a modal footer: Cancel and the primary button, both close-overlay */
    const cancel = anchor(box(20, 250, 100, 32), 'Close overlay')
    const primary = anchor(box(128, 250, 140, 32), 'Close overlay')
    const placed = layout([primary, cancel])
    expect(placed).toHaveLength(1)
    expect(placed[0]!.anchors).toEqual([cancel, primary])
    expect(placed[0]!.x).toBe(288)
  })

  it('never stacks two badges: a second one on the same hotspot moves a row down', () => {
    const spot = box(100, 100, 80, 40)
    const placed = layout([anchor(spot, 'Back'), anchor(spot, '#end')])
    expect(placed.map((p) => [p.x, p.y])).toEqual([
      [200, 98],
      [200, 126],
    ])
  })

  it('hops past a hotspot in the way rather than covering it', () => {
    const primary = anchor(box(128, 250, 140, 32), 'Close overlay')
    const wall = box(276, 150, 80, 200)
    expect(layout([primary], [primary.box, wall]).map((p) => [p.x, p.y])).toEqual([[376, 244]])
  })

  it('takes a row above or below when that clears the hotspot beside it', () => {
    /* Back sits right of the primary button, as tall as it: the badge goes up a row */
    const primary = anchor(box(128, 250, 140, 32), 'Close overlay')
    const back = box(276, 250, 80, 32)
    const [placed] = layout([primary], [primary.box, back])
    expect(placed!.x).toBe(288)
    expect(placed!.y + METRICS.size).toBeLessThanOrEqual(back.y)
  })

  it('does not count a hotspot wrapped around its own (a card around its button) as in the way', () => {
    const button = anchor(box(20, 20, 100, 32), 'Back')
    const card = box(0, 0, 400, 300)
    expect(layout([button], [card, button.box]).map((p) => [p.x, p.y])).toEqual([[140, 14]])
  })

  it('keeps every badge clear of the others when hotspots leave no room', () => {
    const spot = box(100, 100, 80, 40)
    const wall = Array.from({ length: 8 }, (_, n) => box(184 + n * 50, 0, 46, 400))
    const placed = layout([anchor(spot, 'a'), anchor(spot, 'b'), anchor(spot, 'c')], [spot, ...wall])
    expect(placed).toHaveLength(3)
    for (const [n, a] of placed.entries()) for (const b of placed.slice(n + 1)) expect(overlap(a, b)).toBe(false)
  })

  it('keeps far-apart hotspots with the same action apart, and frames apart', () => {
    expect(layout([anchor(box(0, 0, 80, 40), 'Back'), anchor(box(0, 260, 80, 40), 'Back')])).toHaveLength(2)
    expect(
      layout([anchor(box(0, 0, 80, 40), 'Back', 'a'), anchor(box(500, 0, 80, 40), 'Back', 'b')]).map((p) => p.x),
    ).toEqual([100, 600])
  })
})

describe('placeNode', () => {
  const NODE = { radius: 4.5, offset: 6, stroke: 1.5 }

  it('sits a little outside the hotspot’s right edge, clear of a label tight to the box', () => {
    const back = box(20, 20, 60, 24)
    expect(placeNode(back, [back], NODE)).toEqual({ x: 86, y: 32, r: 4.5 })
  })

  it('centres in a tight gap and shrinks so it never covers the neighbour’s outline', () => {
    /* Cancel and the primary button, 8px apart */
    const cancel = box(20, 250, 100, 32)
    const primary = box(128, 250, 140, 32)
    const node = placeNode(cancel, [cancel, primary], NODE)
    expect(node.x).toBe(124)
    expect(node.x + node.r + NODE.stroke / 2).toBeLessThanOrEqual(primary.x)
    expect(node.x - node.r - NODE.stroke / 2).toBeGreaterThanOrEqual(cancel.x + cancel.width)
  })

  it('ignores hotspots that are not level with it', () => {
    const spot = box(20, 20, 60, 24)
    const below = box(84, 100, 60, 24)
    expect(placeNode(spot, [spot, below], NODE)).toEqual({ x: 86, y: 32, r: 4.5 })
  })
})
