import { describe, expect, it } from 'vitest'
import { reachLine } from '../src/integrations/posthog/reach.ts'

describe('reading depth lines', () => {
  const reach = [
    { y: 0, n: 10 },
    { y: 900, n: 30 },
    { y: 1800, n: 60 },
  ]
  it('puts each line where fewer than that share of visits still read', () => {
    /* 100 visits: only 90 reach 100px and only 60 reach 1000px, even across a gap in the buckets. */
    expect(reachLine(reach, 0.75)).toBe(1000)
    expect(reachLine(reach, 0.95)).toBe(100)
    /* 60 of 100 read to the last bucket and no further: half stop past its edge */
    expect(reachLine(reach, 0.5)).toBe(1900)
    expect(reachLine([], 0.5)).toBeUndefined()
  })

  it('marks the first bucket edge below the threshold and continues through an exact tie', () => {
    const sparse = [
      { y: 0, n: 60 },
      { y: 1800, n: 40 },
    ]
    expect(reachLine(sparse, 0.5)).toBe(100)
    expect(reachLine(sparse, 0.4)).toBe(1900)
  })

  it('draws every line when all visits stop in one bucket', () => {
    expect([0.75, 0.5, 0.25].map((share) => reachLine([{ y: 900, n: 40 }], share))).toEqual([1000, 1000, 1000])
  })
})
