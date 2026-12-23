import { DEFAULT_BLEED_MM, printGuideInsets } from '../../../shared/printSizes'
import { useStore } from '../../lib/store'

/** On a frame drawn at a paper size plus bleed: the trim line where the
 *  sheet is cut, and the safe line inside it that text should stay within, on
 *  whole px; elements snap to both (src/lib/printGuides.ts). */
export function PrintGuides({ width, height }: { width: number; height: number }) {
  const shown = useStore((s) => s.viewOptions.printGuides)
  if (!shown) return null
  const insets = printGuideInsets({ width, height }, DEFAULT_BLEED_MM)
  if (!insets) return null
  const line = 'calc(1px / var(--zoom, 1))'
  return (
    <>
      <div
        data-print-trim=""
        className="pointer-events-none absolute"
        style={{ inset: insets.trim, outline: `${line} dashed rgba(236, 0, 140, 0.8)` }}
      />
      <div
        data-print-safe=""
        className="pointer-events-none absolute"
        style={{ inset: insets.safe, outline: `${line} dashed rgba(0, 174, 239, 0.55)` }}
      />
    </>
  )
}
