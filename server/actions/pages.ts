import { nanoid } from 'nanoid'
import { atomic } from '../journal.ts'
import { MAX_PAGES, PageLimitError, store } from '../store.ts'
import { canvasPages } from '../../shared/pages.ts'
import type { Actor, CanvasGuide } from '../../shared/types.ts'
import { broadcast, emitEvent, logActivity, touch } from './effects.ts'

/* ------------------------------------------------------------------ */

export const setCanvasPages = atomic(function setCanvasPages(
  canvasId: string,
  pages: import('../../shared/types.ts').CanvasPageInfo[],
  actor: Actor,
) {
  const saved = store.setPages(canvasId, pages)
  const next = saved?.pages ?? pages
  broadcast(canvasId, { type: 'canvas:pages', pages: next, actor })
  for (const guide of saved?.dropped ?? []) broadcast(canvasId, { type: 'guide', id: guide.id, guide: null, actor })
  return next
})

/** Add one page at the end of the canvas, named `name`, with a fresh id; peers
 *  get the page list. Returns the new page and the whole list. */
export function createCanvasPage(canvasId: string, name: string, actor: Actor) {
  const canvas = store.canvases.get(canvasId)
  if (!canvas) return undefined
  const pages = canvasPages(canvas)
  if (pages.length >= MAX_PAGES) throw new PageLimitError()
  const page = { id: nanoid(10), name }
  return { page, pages: setCanvasPages(canvasId, [...pages, page], actor) }
}

/** Point a page's prototype flow at a frame (or clear it); peers get the page list. */
export function setFlowStart(canvasId: string, pageId: string, frameId: string | null, actor: Actor) {
  const pages = store.setFlowStart(canvasId, pageId, frameId)
  if (pages) broadcast(canvasId, { type: 'canvas:pages', pages, actor })
  return pages
}

/** Paint a page's canvas a color of its own (or clear it); peers get the page list. */
export function setPageBackground(canvasId: string, pageId: string, background: string | null, actor: Actor) {
  const pages = store.setPageBackground(canvasId, pageId, background)
  if (pages) broadcast(canvasId, { type: 'canvas:pages', pages, actor })
  return pages
}

/** Add or move a ruler guide; peers see it at once. Guides are view
 *  furniture, not design content, so the canvas stays as recently edited
 *  as it was and no activity is logged. */
export function setGuide(canvasId: string, guide: CanvasGuide, actor: Actor) {
  const saved = store.setGuide(canvasId, guide)
  if (saved) broadcast(canvasId, { type: 'guide', id: saved.id, guide: saved, actor })
  return saved
}

export function deleteGuide(canvasId: string, guideId: string, actor: Actor) {
  if (store.deleteGuide(canvasId, guideId)) broadcast(canvasId, { type: 'guide', id: guideId, guide: null, actor })
}

/** Copy a page with its frames; peers get the page list and each new frame. */
export async function duplicatePage(canvasId: string, pageId: string, actor: Actor) {
  const copy = await store.duplicatePage(canvasId, pageId, actor.name)
  if (!copy) return undefined
  broadcast(canvasId, { type: 'canvas:pages', pages: copy.pages, actor })
  for (const guide of copy.guides) broadcast(canvasId, { type: 'guide', id: guide.id, guide, actor })
  for (const frame of copy.frames) {
    broadcast(canvasId, { type: 'frame:created', frame, actor })
    emitEvent(canvasId, { type: 'frame.created', frame, actor })
  }
  logActivity(canvasId, actor, `duplicated page “${copy.source.name}” as “${copy.page.name}”`)
  touch(canvasId, actor)
  return copy
}
