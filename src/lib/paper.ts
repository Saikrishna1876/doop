import { backgroundTone, pageBackground } from '../../shared/pageBackground'
import { canvasPages } from '../../shared/pages'
import type { ClientCanvas } from '../../shared/types'
import { useStore } from './store'
import { getTheme, resolveTheme, useTheme, type ResolvedTheme } from './theme'

/** What the canvas behind a page's frames looks like: its own color when
 *  the page has one, else the theme paper; and whether light or dark ink
 *  reads on it. */
export interface Paper {
  background: string | null
  tone: ResolvedTheme
}

export function paperOf(
  canvas: Pick<ClientCanvas, 'id' | 'pages'> | null,
  pageId: string | null,
  theme: ResolvedTheme,
): Paper {
  const page = canvas ? canvasPages(canvas).find((p) => p.id === pageId) : undefined
  const background = pageBackground(page)
  return { background, tone: background ? backgroundTone(background) : theme }
}

/** The paper of the page being viewed, following the theme and the page. It
 *  reads only the page's color, so an edit to a frame does not draw it again. */
export function usePaper(): Paper {
  const { resolved } = useTheme()
  const background = useStore((s) => {
    const preview = s.pageBackgroundPreview
    if (preview && preview.canvasId === s.canvas?.id && preview.pageId === s.activePageId) return preview.color
    return paperOf(s.canvas, s.activePageId, resolved).background
  })
  return { background, tone: background ? backgroundTone(background) : resolved }
}

/** The paper of one page of the open canvas, read once (a save queued now
 *  keeps the paper it was drawn on). */
export function currentPaper(pageId: string | null): Paper {
  return paperOf(useStore.getState().canvas, pageId, resolveTheme(getTheme()))
}
