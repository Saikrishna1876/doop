import { hexToRgb, rgbToHex, type Cmyk } from './cmyk.ts'

/**
 * The print color map: a canvas's design colors that print with exact
 * inks, without a token. A frame keeps using the color as it is (#00aeef in
 * its CSS); the print export prints every solid use of that color as the
 * inks given here. Colors not in the map are converted through the print
 * profile.
 */

export interface PrintColor {
  /** lowercase #rrggbb */
  hex: string
  cmyk: Cmyk
}

const MAX_PRINT_COLORS = 300

const ink = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 ? Math.round(value * 10) / 10 : null

/** A color map read from a request: the map, or why it is refused. Later entries for a hex win. */
export function parsePrintColors(value: unknown): PrintColor[] | string {
  if (!Array.isArray(value)) return 'colors must be a list of { hex, cmyk: { c, m, y, k } }'
  if (value.length > MAX_PRINT_COLORS) return `a canvas maps at most ${MAX_PRINT_COLORS} print colors`
  const byHex = new Map<string, PrintColor>()
  for (const entry of value as unknown[]) {
    const raw = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {}
    const hex = typeof raw.hex === 'string' ? normalizeHex(raw.hex) : null
    if (!hex) return `invalid color “${String(raw.hex)}”: use #rrggbb`
    const cmyk = typeof raw.cmyk === 'object' && raw.cmyk !== null ? (raw.cmyk as Record<string, unknown>) : {}
    const inks = [ink(cmyk.c), ink(cmyk.m), ink(cmyk.y), ink(cmyk.k)]
    if (inks.some((n) => n === null)) return `invalid inks for ${hex}: c, m, y and k from 0 to 100`
    const [c, m, y, k] = inks as [number, number, number, number]
    byHex.set(hex, { hex, cmyk: { c, m, y, k } })
  }
  return [...byHex.values()]
}

/** `#abc`, `#AABBCC` or `aabbcc` as `#aabbcc`; null for anything else. */
export function normalizeHex(value: string): string | null {
  const body = value.trim().replace(/^#/, '').toLowerCase()
  if (/^[0-9a-f]{3}$/.test(body)) return `#${[...body].map((ch) => ch + ch).join('')}`
  return /^[0-9a-f]{6}$/.test(body) ? `#${body}` : null
}

const NAMED: Record<string, string> = { black: '#000000', white: '#ffffff' }

/** The solid colors a design names, in order of first use, with how often:
 *  hex literals, opaque rgb() and black / white. What the print color map can pin. */
export function designColors(text: string): { hex: string; uses: number }[] {
  const uses = new Map<string, number>()
  const add = (hex: string | null) => hex && uses.set(hex, (uses.get(hex) ?? 0) + 1)
  const pattern =
    /#([0-9a-f]{6}|[0-9a-f]{3})(?![0-9a-z])|rgba?\(\s*(\d{1,3})[\s,]+(\d{1,3})[\s,]+(\d{1,3})\s*(?:[,/]\s*([\d.]+%?)\s*)?\)|[:\s,(](black|white)(?=[\s;,)"'!])/gi
  for (const match of text.matchAll(pattern)) {
    if (match[1]) add(normalizeHex(match[1]))
    else if (match[2] !== undefined) {
      const alpha = match[5]
      const opaque = alpha === undefined || alpha === '1' || alpha === '100%'
      const rgb = [match[2], match[3], match[4]].map(Number) as [number, number, number]
      if (opaque && rgb.every((n) => n <= 255)) add(rgbToHex(rgb))
    } else if (match[6]) add(NAMED[match[6].toLowerCase()] ?? null)
  }
  return [...uses].map(([hex, count]) => ({ hex, uses: count }))
}

/** The map as hex -> inks, for the export. */
export function printColorMap(colors: readonly PrintColor[] | undefined): Map<string, Cmyk> {
  return new Map((colors ?? []).filter((color) => hexToRgb(color.hex)).map((color) => [color.hex, color.cmyk]))
}
