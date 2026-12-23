import { describe, expect, it } from 'vitest'
import { normalizeTokenValue } from '../shared/designTokens.ts'
import { bleedPx, PAPER_SIZES, paperFor, printFrameSize, printGuideInsets, trimSizeMm } from '../shared/printSizes.ts'
import { SCREEN_SIZES, screenSizeFor } from '../shared/frameSizes.ts'

describe('token values', () => {
  it('refuses new CMYK token values, including a nested function', () => {
    expect(normalizeTokenValue('device-cmyk(1 0 0 0, #00AEEF)')).toBeNull()
    expect(normalizeTokenValue('var(--other, device-cmyk(1 0 0 0))')).toBeNull()
  })
})

describe('print sizes', () => {
  it('draws A4 with 3 mm bleed at 818 x 1147 px: the paper in whole px plus 12 px each side', () => {
    expect(printFrameSize({ width: 210, height: 297 }, 3)).toEqual({ width: 818, height: 1147 })
    expect(printFrameSize({ width: 210, height: 297 }, 3, true)).toEqual({ width: 1147, height: 818 })
    expect(bleedPx(3)).toBe(12)
    expect(bleedPx(0)).toBe(0)
  })

  it('snaps a frame back to the exact paper it is drawn at', () => {
    expect(trimSizeMm({ width: 818, height: 1147 }, 3)).toEqual({ width: 210, height: 297, paper: 'A4' })
    expect(trimSizeMm({ width: 1147, height: 818 }, 3).paper).toBe('A4 landscape')
    /* a frame drawn before the bleed went to whole px is still A4 */
    expect(trimSizeMm({ width: 817, height: 1146 }, 3).paper).toBe('A4')
    for (const paper of PAPER_SIZES) expect(trimSizeMm(printFrameSize(paper, 3), 3).paper).toBe(paper.label)
    expect(trimSizeMm({ width: 640, height: 360 }, 3).paper).toBeNull()
    expect(paperFor(99.1, 209.8)?.id).toBe('dl')
  })

  it('puts the trim and safe lines on whole px, and none on a frame that is no paper', () => {
    expect(printGuideInsets({ width: 818, height: 1147 }, 3)).toEqual({ trim: 12, safe: 24 })
    expect(printGuideInsets({ width: 640, height: 360 }, 3)).toBeNull()
  })
})

describe('screen frame sizes', () => {
  it('names a frame drawn at a listed size, and nothing else', () => {
    expect(screenSizeFor({ width: 1080, height: 1350 })?.label).toBe('Instagram post')
    expect(screenSizeFor({ width: 1081, height: 1350 })).toBeNull()
  })

  it('lists each size once, so the picker always shows the size it applied', () => {
    const sizes = SCREEN_SIZES.map((s) => `${s.width}x${s.height}`)
    expect(new Set(sizes).size).toBe(sizes.length)
  })
})
