type Channels = [number, number, number]

/** Keep fractional channels until display so editing one doesn't round the others. */
export function rgbToHsl([r, g, b]: Channels): Channels {
  const high = Math.max(r, g, b)
  const low = Math.min(r, g, b)
  const span = high - low
  const lightness = (high + low) / 510
  if (!span) return [0, 0, lightness * 100]
  const sector = high === r ? (g - b) / span : high === g ? (b - r) / span + 2 : (r - g) / span + 4
  const saturation = span / (255 - Math.abs(high + low - 255))
  return [(sector * 60 + 360) % 360, saturation * 100, lightness * 100]
}

export function hslToRgb([h, s, l]: Channels): Channels {
  const lightness = l / 100
  const amplitude = (s / 100) * Math.min(lightness, 1 - lightness)
  function channel(offset: number) {
    const k = (offset + h / 30) % 12
    return Math.round(255 * (lightness - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
  }
  return [channel(0), channel(8), channel(4)]
}
