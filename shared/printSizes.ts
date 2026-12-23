/**
 * Paper sizes for print frames, and the CSS px <-> mm arithmetic. A CSS px is
 * a physical unit (1in = 96px), and Chrome prints it at 72/96 pt, so a frame
 * of N px prints N × 25.4 / 96 mm wide. A print frame is drawn at its trim
 * size plus the bleed on every side, so backgrounds simply run past the cut.
 */

const PX_PER_MM = 96 / 25.4
export const PT_PER_MM = 72 / 25.4

/** The bleed print shops ask for unless they say otherwise. */
export const DEFAULT_BLEED_MM = 3
export const MAX_BLEED_MM = 10

export interface PaperSize {
  id: string
  label: string
  /** portrait, in mm */
  width: number
  height: number
}

export const PAPER_SIZES: readonly PaperSize[] = [
  { id: 'a3', label: 'A3', width: 297, height: 420 },
  { id: 'a4', label: 'A4', width: 210, height: 297 },
  { id: 'a5', label: 'A5', width: 148, height: 210 },
  { id: 'a6', label: 'A6', width: 105, height: 148 },
  { id: 'dl', label: 'DL', width: 99, height: 210 },
  { id: 'letter', label: 'US Letter', width: 215.9, height: 279.4 },
  { id: 'legal', label: 'US Legal', width: 215.9, height: 355.6 },
  { id: 'tabloid', label: 'Tabloid', width: 279.4, height: 431.8 },
  { id: 'half-letter', label: 'Half Letter', width: 139.7, height: 215.9 },
  { id: 'card-eu', label: 'Business card (EU)', width: 55, height: 85 },
  { id: 'card-us', label: 'Business card (US)', width: 50.8, height: 88.9 },
]

const mmToPx = (mm: number) => mm * PX_PER_MM
const pxToMm = (px: number) => px / PX_PER_MM

/** The bleed in whole px (3 mm is 11.34 px, so 12): the trim line sits on the pixel grid, where an
 *  element can be placed on it exactly, and the bleed is never short of what the printer asked for. */
export const bleedPx = (bleedMm: number) => Math.max(0, Math.ceil(mmToPx(bleedMm) - 1e-9))

/** The frame size in CSS px for a trim size plus bleed: the trim rounded up to whole px, plus the
 *  whole-px bleed on each side. A4 + 3 mm is 794 + 2 × 12 = 818 × 1147. */
export function printFrameSize(
  paper: Pick<PaperSize, 'width' | 'height'>,
  bleedMm: number,
  landscape = false,
): { width: number; height: number } {
  const [w, h] = landscape ? [paper.height, paper.width] : [paper.width, paper.height]
  const bleed = 2 * bleedPx(bleedMm)
  return { width: Math.ceil(mmToPx(w) - 1e-9) + bleed, height: Math.ceil(mmToPx(h) - 1e-9) + bleed }
}

/** Where a print frame's guides sit, in whole px in from each edge: the trim line at the bleed, the safe
 *  line as far again inside it. Null for a frame that is no paper size. */
export function printGuideInsets(
  frame: { width: number; height: number },
  bleedMm: number,
): { trim: number; safe: number } | null {
  if (!trimSizeMm(frame, bleedMm).paper) return null
  const trim = bleedPx(bleedMm)
  return { trim, safe: trim + bleedPx(bleedMm || DEFAULT_BLEED_MM) }
}

/** The paper a trim size is, within half a millimetre (a frame is whole px, about 0.26 mm each). */
export function paperFor(widthMm: number, heightMm: number): (PaperSize & { landscape: boolean }) | null {
  const near = (a: number, b: number) => Math.abs(a - b) <= 0.5
  for (const paper of PAPER_SIZES) {
    if (near(widthMm, paper.width) && near(heightMm, paper.height)) return { ...paper, landscape: false }
    if (near(widthMm, paper.height) && near(heightMm, paper.width)) return { ...paper, landscape: true }
  }
  return null
}

/** A frame's trim size in mm: its size less the bleed, snapped to the paper it is. */
export function trimSizeMm(
  frame: { width: number; height: number },
  bleedMm: number,
): { width: number; height: number; paper: string | null } {
  const width = pxToMm(frame.width - 2 * bleedPx(bleedMm))
  const height = pxToMm(frame.height - 2 * bleedPx(bleedMm))
  const paper = paperFor(width, height)
  if (!paper) return { width, height, paper: null }
  return {
    width: paper.landscape ? paper.height : paper.width,
    height: paper.landscape ? paper.width : paper.height,
    paper: paper.label + (paper.landscape ? ' landscape' : ''),
  }
}
