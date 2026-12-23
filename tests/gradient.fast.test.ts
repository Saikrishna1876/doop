import { describe, expect, it } from 'vitest'
import { gradientCss, insertStop, readGradient } from '../src/components/fill/gradient'

const red = 'rgb(255, 0, 0)'
const blue = 'rgb(0, 0, 255)'
const clear = 'rgba(0, 0, 0, 0)'

describe('CSS backgrounds in the Fill section', () => {
  it('distributes implicit stops and preserves the shape of an elliptical gradient', () => {
    const g = readGradient(`radial-gradient(at 20% 75%, ${red} 10%, ${clear}, ${blue} 80%, ${red})`, {})!
    expect(g.stops.map((s) => s.position)).toEqual([10, 45, 80, 100])
    expect(gradientCss(g)).toBe(
      'radial-gradient(ellipse at 20% 75%, #ff0000 10%, rgba(0, 0, 0, 0) 45%, #0000ff 80%, #ff0000 100%)',
    )
  })

  it('keeps an inline token and independent opacity but renders resolved previews', () => {
    const g = readGradient(`conic-gradient(from 25deg at 20% 30%, color(srgb 1 0 0 / 0.4) 0%, ${blue})`, {
      'background-image': 'conic-gradient(from 25deg at 20% 30%, rgb(from var(--brand) r g b / 0.4) 0%, blue)',
    })!
    expect(gradientCss(g)).toContain('rgb(from var(--brand) r g b / 0.4)')
    expect(gradientCss(g, true)).toContain('rgba(255, 0, 0, 0.4)')
  })

  it('adds stops into fades and leaves space around coincident handles', () => {
    const { stops } = readGradient(`linear-gradient(${red}, ${clear})`, {})!
    expect(insertStop(stops)).toEqual({ position: 50, color: '#ff0000', alpha: 0.5 })
    expect(insertStop([stops[0]!]).position).toBe(100)
    expect(insertStop([stops[1]!, stops[1]!]).position).toBe(0)
  })

  it.each([
    ['linear', '90deg', 'var(--angle)'],
    ['radial', 'at 20% 30%', 'at var(--x) 30%'],
    ['conic', 'from 45deg', 'from var(--spin)'],
  ])('leaves variable-driven %s geometry intact', (type, computed, authored) => {
    expect(
      readGradient(`${type}-gradient(${computed}, ${red}, ${blue})`, {
        background: `${type}-gradient(${authored}, red, blue)`,
      }),
    ).toBeNull()
  })

  it.each([
    `linear-gradient(${red}, ${blue}), url("x")`,
    `repeating-linear-gradient(${red}, ${blue})`,
    `linear-gradient(to right top, ${red}, ${blue})`,
    `radial-gradient(closest-side, ${red}, ${blue})`,
    `linear-gradient(${red} 10px, ${blue})`,
    `linear-gradient(in oklab, ${red}, ${blue})`,
  ])('requires explicit replacement for %s', (image) => expect(readGradient(image, {})).toBeNull())
})
