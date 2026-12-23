import { describe, expect, it } from 'vitest'
import { hslToRgb, rgbToHsl } from '../src/lib/colorChannels'

describe('picker color channels', () => {
  it('converts hue in degrees and saturation and lightness as percentages', () => {
    expect(rgbToHsl([255, 0, 128])[0]).toBeCloseTo(329.88)
    expect(rgbToHsl([0, 255, 0])).toEqual([120, 100, 50])
    expect(hslToRgb([360, 100, 50])).toEqual([255, 0, 0])
    expect(hslToRgb([270, 50, 40])).toEqual([102, 51, 153])
  })

  it('round-trips dark, light, gray and saturated colors without rounding the intermediate HSL', () => {
    for (const r of [0, 1, 52, 127, 254, 255]) {
      for (const g of [0, 1, 52, 127, 254, 255]) {
        for (const b of [0, 1, 52, 127, 254, 255]) {
          expect(hslToRgb(rgbToHsl([r, g, b]))).toEqual([r, g, b])
        }
      }
    }
  })
})
