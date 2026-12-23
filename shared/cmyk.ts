export interface Cmyk {
  /** each ink 0-100, in percent */
  c: number
  m: number
  y: number
  k: number
}

const HEX_RE = /^#([0-9a-f]{6})$/i

/** The highest total ink a coated sheet takes before it smears or sets off (ISO coated, FOGRA39). */
export const MAX_TOTAL_INK = 300

export function totalInk({ c, m, y, k }: Cmyk): number {
  return c + m + y + k
}

export function hexToRgb(hex: string): [number, number, number] | null {
  const match = HEX_RE.exec(hex)
  if (!match) return null
  const n = parseInt(match[1]!, 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export function rgbToHex([r, g, b]: readonly [number, number, number]): string {
  return `#${[r, g, b].map((n) => n.toString(16).padStart(2, '0')).join('')}`
}
