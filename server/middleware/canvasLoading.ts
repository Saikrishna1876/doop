import { canvasPages } from '../../shared/pages.ts'
import express from 'express'
import { store, type HoldScope } from '../store.ts'
import * as actions from '../actions.ts'

/* Each route declares what it needs after the session gate. The handler still checks
   access and handles missing targets. Keep loaded pages until the response closes. */
/** What a route reads: loaded before it runs, and held (`scope`) until its response is done. */
type LoadTarget = { canvasId: string; load: () => Promise<unknown>; scope?: HoldScope }

const wholeCanvas = (canvasId: string): LoadTarget => ({ canvasId, load: () => store.load(canvasId), scope: 'all' })

const framesOfCanvas = (canvasId: string, frameIds: readonly string[]): LoadTarget => ({
  canvasId,
  load: () => store.loadForFrames(canvasId, frameIds),
  scope: store.framesScope(canvasId, frameIds),
})

/** No frame HTML, but what is kept with an open canvas (its agent tasks): every route may read
 *  that (store.loadContent). Nothing is held: no page is read for it. */
const contentOf = (canvasId: string): LoadTarget => ({ canvasId, load: () => store.loadContent(canvasId) })

type RouteParams = { id: string; canvasId?: string }

function loadFirst(
  target: (req: express.Request<RouteParams>) => LoadTarget | undefined | Promise<LoadTarget | undefined>,
) {
  return async <P extends RouteParams>(req: express.Request<P>, res: express.Response, next: express.NextFunction) => {
    const found = await target(req)
    if (found) {
      await found.load()
      if (found.scope && !res.closed) res.once('close', store.hold(found.canvasId, found.scope))
    }
    next()
  }
}

function onCanvas(id: string, load: (id: string) => LoadTarget) {
  return store.getCanvas(id) ? load(id) : undefined
}

export const loadCanvas = loadFirst((req) => onCanvas(req.params.canvasId ?? req.params.id, wholeCanvas))
export const loadCanvasContent = loadFirst((req) => onCanvas(req.params.id, contentOf))
export const loadNewFramePage = loadFirst((req) => {
  const canvasId = req.params.id
  const canvas = store.getCanvas(canvasId)
  if (!canvas) return
  const named = req.body?.pageId
  const pageId = typeof named === 'string' ? named : canvasPages(canvas)[0]!.id
  return { canvasId, load: () => store.loadForPage(canvasId, pageId), scope: store.pageScope(canvasId, pageId) }
})
export const loadStackFrames = loadFirst((req) => {
  const writes: unknown = req.body?.frames
  const ids = Array.isArray(writes)
    ? writes.flatMap((w: { id?: unknown }) => (typeof w?.id === 'string' ? [w.id] : []))
    : []
  return onCanvas(req.params.id, (id) => framesOfCanvas(id, ids))
})
export const loadFrame = loadFirst((req) => {
  const id = req.params.id
  const canvasId = store.getFrame(id)?.canvasId
  if (canvasId) return framesOfCanvas(canvasId, [id])
})
export const loadFrameCanvas = loadFirst((req) => {
  const canvasId = store.getFrame(req.params.id)?.canvasId
  if (canvasId) return wholeCanvas(canvasId)
})

/** What a comment route reads: the frame it is pinned to and the frame a
 *  move takes it to (an element's id is stamped there). A canvas comment reads none.
 *  Finding the comment reads its canvas's comments when they are not in memory. */
export const loadComment = loadFirst(async (req) => {
  const comment = await actions.comment(String(req.params.id))
  if (!comment) return undefined
  const canvasId = comment.canvasId
  const moveTo = (req.body as { frameId?: unknown } | undefined)?.frameId
  const frameIds = [comment.frameId, moveTo].filter(
    (id): id is string => typeof id === 'string' && store.getFrame(id)?.canvasId === canvasId,
  )
  if (!frameIds.length) return contentOf(canvasId)
  return framesOfCanvas(canvasId, frameIds)
})
