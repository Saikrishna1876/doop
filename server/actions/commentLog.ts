import { store } from '../store.ts'
import * as persist from '../db/persist.ts'
import type { ElementComment } from '../../shared/types.ts'

/* ------------------------------------------------------------------ */
/* Comments: pinned to a specific element inside a frame, or to a      */
/* point on the canvas. Comments mentioning @Doop are routed to the    */
/* resident agent; the rest are notes for the humans in the room.      */
/* ------------------------------------------------------------------ */

/*
 * A canvas's comments are in memory while the canvas is in use, not from boot, and dropped by
 * `evictIdleComments` once the canvas has been left alone. Code outside this module reaches them
 * only through what reads them first when they are not in memory: `comments` (a canvas's),
 * `comment` (one, by id) and the changes below (post, reply, resolve, move, retry), so it can
 * never see a canvas's comments as missing. Once read, everything works on memory,
 * synchronously, so posting or resolving on an open canvas never waits on the database; inside
 * this module `loadedComments` / `loadedComment` read what is in memory, after a load.
 */
export const commentLog = new Map<string, ElementComment[]>()

// canvasId -> entries (newest first)
/** canvases with their comments in memory -> when something last asked for them; and the reads in flight */
const commentsUsed = new Map<string, number>()

const commentsReading = new Map<string, Promise<void>>()

/** The canvas's comments in memory, read from the database the first time something needs
 *  them and shared by concurrent calls. */
export function loadComments(canvasId: string): Promise<void> {
  if (commentLog.has(canvasId)) {
    commentsUsed.set(canvasId, Date.now())
    return Promise.resolve()
  }
  let reading = commentsReading.get(canvasId)
  if (!reading) {
    reading = persist
      .readComments(canvasId)
      .then((list) => {
        /* a canvas deleted while it was read keeps nothing */
        if (commentLog.has(canvasId) || !store.getCanvas(canvasId)) return
        commentLog.set(canvasId, list)
        commentsUsed.set(canvasId, Date.now())
      })
      .finally(() => commentsReading.delete(canvasId))
    commentsReading.set(canvasId, reading)
  }
  return reading
}

/** A canvas's comments, newest first, read first when they are not in memory. */
export async function canvasComments(canvasId: string): Promise<ElementComment[]> {
  await loadComments(canvasId)
  return loadedComments(canvasId)
}

/** A comment by its id alone, its canvas's comments read first when they are not in memory. */
export async function locateComment(commentId: string): Promise<ElementComment | undefined> {
  const loaded = loadedComment(commentId)
  if (loaded) {
    commentsUsed.set(loaded.canvasId, Date.now())
    return loaded
  }
  const canvasId = await persist.readCommentCanvas(commentId)
  if (!canvasId) return undefined
  await loadComments(canvasId)
  return loadedComment(commentId)
}

/** The canvas's comments in memory when one of them asks an agent for work nobody has taken:
 *  what a resident sweep looks for, without reading every canvas's comments it is asked about. */
export async function loadAgentComments(canvasId: string): Promise<void> {
  if (commentLog.has(canvasId) || (await persist.hasOpenAgentComments(canvasId))) await loadComments(canvasId)
}

/** Drop the comments of canvases nobody has asked for them for `idleMs`, once the canvas itself
 *  is idle (no page in memory, nothing reading, holding or using it) and none of its comment
 *  writes is on its way or given up (memory would be the only copy). Returns how many canvases'
 *  comments were dropped. */
export function evictIdleComments(idleMs: number, now = Date.now()): number {
  let dropped = 0
  for (const [canvasId, usedAt] of commentsUsed) {
    if (now - usedAt < idleMs || store.isBusy(canvasId) || persist.commentWritePending(canvasId)) continue
    commentLog.delete(canvasId)
    commentsUsed.delete(canvasId)
    dropped++
  }
  return dropped
}

/** For tests: a canvas's comments in memory, as reading them would leave them. */
export function setComments(canvasId: string, list: ElementComment[]) {
  commentLog.set(canvasId, list)
  commentsUsed.set(canvasId, Date.now())
}

/** Canvases with their comments in memory, for `/healthz/store`. */
export function commentsInMemory(): number {
  return commentLog.size
}

/** The canvas's comments in memory, newest first: for code here that runs after `loadComments`. */
function loadedComments(canvasId: string): ElementComment[] {
  return commentLog.get(canvasId) ?? []
}

/** A comment by id among the canvases whose comments are in memory: for code here that runs
 *  after `locateComment`. */
export function loadedComment(commentId: string): ElementComment | undefined {
  for (const list of commentLog.values()) {
    const c = list.find((x) => x.id === commentId)
    if (c) return c
  }
  return undefined
}
