import type { CanvasGuide, Frame } from '../../shared/types'
import { DEFAULT_BLEED_MM, printGuideInsets } from '../../shared/printSizes'

/**
 * A print frame's trim and safe lines (shared/printSizes.ts) as snap guides, in world px: what an
 * element moved, resized or drawn inside the frame lines up with, the way it lines up with a ruler
 * guide. A turned frame's lines are not upright on the page, so it has none.
 */
export function printSnapGuides(frame: Frame | null | undefined): CanvasGuide[] {
  if (!frame || frame.rotation) return []
  const insets = printGuideInsets(frame, DEFAULT_BLEED_MM)
  if (!insets) return []
  const pageId = frame.pageId ?? ''
  return [insets.trim, insets.safe].flatMap((inset, index) => {
    const kind = index === 0 ? 'trim' : 'safe'
    const line = (axis: CanvasGuide['axis'], side: string, at: number): CanvasGuide => ({
      id: `print:${frame.id}:${kind}:${side}`,
      pageId,
      axis,
      at,
    })
    return [
      line('v', 'left', frame.x + inset),
      line('v', 'right', frame.x + frame.width - inset),
      line('h', 'top', frame.y + inset),
      line('h', 'bottom', frame.y + frame.height - inset),
    ]
  })
}
