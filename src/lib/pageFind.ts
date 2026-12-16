import { readingOrder } from '../../shared/frameOrder'
import { canvasPages, framePageId } from '../../shared/pages'
import type { Canvas, CanvasPageInfo, Frame } from '../../shared/types'

/** Where a name matched: the slice `[start, end)` the row highlights. */
export interface NameMatch {
  start: number
  end: number
}

export interface PageFindGroup {
  page: CanvasPageInfo
  /** the page's own name matched, not only frames on it */
  match: NameMatch | null
  frames: { frame: Frame; match: NameMatch }[]
}

/** A case-blind match read off the name itself, so the slice is the name's own letters: lowercasing first can
 *  change a name's length (`İ` lowercases to two code units) and shift the marked slice. */
function matchName(name: string, pattern: RegExp): NameMatch | null {
  const hit = pattern.exec(name)
  return hit ? { start: hit.index, end: hit.index + hit[0].length } : null
}

/**
 * The Pages section's Find, as in Figma: every page whose name matches, and every frame on any page whose name
 * does, grouped under its page in the page list's order and in reading order within it. Names only, so it reads
 * no frame HTML and finds frames on pages not loaded yet. An empty query finds nothing.
 */
export function findInPages(canvas: Pick<Canvas, 'id' | 'pages' | 'frames'>, query: string): PageFindGroup[] {
  const q = query.trim()
  if (!q) return []
  const pattern = new RegExp(q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'iu')
  const framesByPage = new Map<string, Frame[]>()
  for (const frame of canvas.frames) {
    if (!matchName(frame.name, pattern)) continue
    const pageId = framePageId(canvas, frame)
    const onPage = framesByPage.get(pageId)
    if (onPage) onPage.push(frame)
    else framesByPage.set(pageId, [frame])
  }
  return canvasPages(canvas).flatMap((page) => {
    const match = matchName(page.name, pattern)
    const frames = readingOrder(framesByPage.get(page.id) ?? []).map((frame) => ({
      frame,
      match: matchName(frame.name, pattern)!,
    }))
    return match || frames.length ? [{ page, match, frames }] : []
  })
}
