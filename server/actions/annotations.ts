import { runOperation } from '../workBudget.ts'
import { checkpoint } from '../journal.ts'
import { store } from '../store.ts'
import * as persist from '../db/persist.ts'
import { FRAME_COMMENT_SELECTOR } from '../../shared/comments.ts'
import { isElementId, newElementId } from '../../shared/elementId.ts'
import {
  hasElementId,
  MAX_ELEMENT_SELECTOR_CHARS,
  MAX_STAMPS_PER_WRITE,
  stampAll,
  stampElementId,
  type StampOutcome,
} from '../../shared/elementIds.ts'
import type { ElementComment, Frame } from '../../shared/types.ts'
import { broadcast, dropKey, resolveActor } from './effects.ts'
import { locateComment, loadedComment } from './commentLog.ts'
import { isFrameStreaming } from './playback.ts'

/** Where a new comment sits: on an element inside a frame (by its
 *  `data-doop-id`), on a frame as a whole at a design point, or at a world
 *  point on one page of the canvas. */
export type CommentAnchor =
  | {
      frame: Frame
      elementId?: string
      snippet: string
      point?: { x: number; y: number }
      elementOrigin?: { x: number; y: number }
    }
  | { pageId: string; x: number; y: number }

/** What a client knows about the element it is pointing at: the positional
 *  path the live document answered with, the id the element already wears if
 *  any, an excerpt, and the design point of the click. */
export interface FrameAnchorInput {
  selector?: unknown
  elementId?: unknown
  snippet?: unknown
  x?: unknown
  y?: unknown
  elementOrigin?: unknown
}

export { MAX_ELEMENT_SELECTOR_CHARS }

/* Stamps that are in a frame's HTML in memory but not yet known to be on
   disk, per frame: the write that carries them, while one is out. An id is
   handed out only once its frame write has landed, whichever request made
   it and whether or not that first write failed. */
const unsavedStamps = new Map<string, { ids: Set<string>; write?: Promise<void> }>()

/** Resolves true once `id` is in a stored copy of the frame: at once for an
 *  id that was never pending, else after the write that carries it (a write
 *  already out is waited for; one that failed is retried once by this
 *  caller). False when the frame is gone or the write fails. */
async function stampSaved(frameId: string, id: string): Promise<boolean> {
  let tried = false
  for (;;) {
    const pending = unsavedStamps.get(frameId)
    if (!pending?.ids.has(id)) return true
    if (pending.write) {
      await pending.write
      continue
    }
    const frame = store.getFrame(frameId)
    if (tried || !frame) return false
    tried = true
    /* the row is taken from the frame as it is now: every stamp so far goes in */
    const carried = new Set(pending.ids)
    const write: Promise<void> = persist
      .saveFrameNow(frame)
      .then(
        () => {
          /* deleted while the write was out: the write must not bring it back */
          if (!store.getFrame(frameId)) persist.deleteFrame(frameId, frame.canvasId)
          for (const stamp of carried) pending.ids.delete(stamp)
          if (!pending.ids.size && unsavedStamps.get(frameId) === pending) unsavedStamps.delete(frameId)
        },
        (err: unknown) => {
          console.error(`[comments] element id stamp on frame ${frameId} not written:`, err)
        },
      )
      .finally(() => {
        if (pending.write === write) pending.write = undefined
      })
    pending.write = write
  }
}

/** Make the element a positional selector names addressable by id: the id
 *  it already carries, or a fresh `data-doop-id` written into the frame's
 *  HTML as an annotation (sign-off stands, no design-history version, no
 *  activity line). Whatever names the id (a comment, a copied link) is
 *  written after this returns, so the frame carrying it is on disk first.
 *  Undefined when the frame is gone, is being streamed into, the selector
 *  does not resolve in the stored HTML, or the stamp cannot be written (it
 *  then stays in memory, unnamed, and goes to disk with a later save). */
export async function ensureElementId(
  frameId: string,
  selector: string,
  by: string,
  /** the live element's excerpt, when known: the stamp is refused if the
   *  saved element at that path is not the one the client saw */
  like?: string,
  /** the id to write if the element has none (the caller mints it); a fresh one without */
  id?: string,
): Promise<{ id: string; frame: Frame } | undefined> {
  const frame = store.getFrame(frameId)
  if (!frame || isFrameStreaming(frameId)) return undefined
  const stamped = stampElementId(frame.html, selector.slice(0, MAX_ELEMENT_SELECTOR_CHARS), { like, id })
  if (!stamped) return undefined
  if (stamped.html === frame.html) {
    if (!(await stampSaved(frameId, stamped.id))) return undefined
    /* the frame may have been deleted while the write was awaited */
    const current = store.getFrame(frameId)
    return current ? { id: stamped.id, frame: current } : undefined
  }
  const next = store.updateFrame(frameId, { html: stamped.html }, by, { annotation: true })
  if (!next) return undefined
  const pending = unsavedStamps.get(frameId) ?? { ids: new Set<string>() }
  pending.ids.add(stamped.id)
  unsavedStamps.set(frameId, pending)
  /* a sub-commit: the stamp is an annotation that stands whatever becomes of the request
     (it goes to disk here, before anything names it), and nothing is held across the write */
  checkpoint()
  if (!(await stampSaved(frameId, stamped.id))) return undefined
  /* deleted meanwhile: an update now would put it back on every screen */
  if (!store.getFrame(frameId)) return undefined
  broadcast(next.canvasId, { type: 'frame:updated', frame: next, actor: resolveActor({ name: by, kind: 'user' }) })
  return { id: stamped.id, frame: next }
}

/** An anchor inside a frame, as a client sent it. An element is kept by the
 *  id it carries, else stamped from the positional selector; when neither
 *  works (the element came from a script, or the frame is mid-stream) the
 *  comment lands on the frame at the point instead, so it is never lost. A
 *  client that sends no point (older apps) still gets a frame comment, one
 *  that is listed without a pin. */
export async function frameAnchor(frame: Frame, input: FrameAnchorInput, by: string): Promise<CommentAnchor> {
  const point =
    Number.isFinite(input.x) && Number.isFinite(input.y) ? { x: Number(input.x), y: Number(input.y) } : undefined
  const origin = input.elementOrigin
  const elementOrigin =
    point &&
    origin &&
    typeof origin === 'object' &&
    'x' in origin &&
    'y' in origin &&
    Number.isFinite(origin.x) &&
    Number.isFinite(origin.y)
      ? { x: Number(origin.x), y: Number(origin.y) }
      : undefined
  const placement = { ...(point ? { point } : {}), ...(elementOrigin ? { elementOrigin } : {}) }
  const snippet = String(input.snippet ?? '').slice(0, 400)
  const selector = String(input.selector ?? '').trim()
  const onElement = selector !== '' && selector !== FRAME_COMMENT_SELECTOR
  if (
    isElementId(input.elementId) &&
    hasElementId(frame.html, input.elementId) &&
    (await stampSaved(frame.id, input.elementId))
  ) {
    return { frame, elementId: input.elementId, snippet, ...placement }
  }
  if (onElement) {
    /* through the canvas write entry, as the /element-id route stamps */
    const { runCanvasWrite } = await canvasWrites()
    const stamped = await runCanvasWrite(frame.canvasId, {
      type: 'stamp-element-id',
      frameId: frame.id,
      selector,
      by,
      ...(snippet ? { like: snippet } : {}),
      elementId: newElementId(),
    })
    if (stamped) return { frame: stamped.frame, elementId: stamped.id, snippet, ...placement }
  }
  return { frame, snippet: '', ...(point ? { point } : {}) }
}

/** The anchor as it is written onto a comment; what the anchor does not
 *  carry is absent, so a moved comment sheds its old frame, element or page. */
export function anchorFields(
  anchor: CommentAnchor,
): Pick<ElementComment, 'frameId' | 'elementId' | 'snippet' | 'pageId' | 'x' | 'y' | 'elementOrigin'> {
  if ('frame' in anchor) {
    return {
      frameId: anchor.frame.id,
      ...(anchor.elementId ? { elementId: anchor.elementId } : {}),
      snippet: anchor.snippet,
      ...anchor.point,
      ...(anchor.elementOrigin ? { elementOrigin: anchor.elementOrigin } : {}),
    }
  }
  return { snippet: '', pageId: anchor.pageId, x: anchor.x, y: anchor.y }
}

/** Comments anchored by a positional CSS path before element ids existed:
 *  stamp each element and keep the comment on it. Runs once after boot, frame
 *  by frame: every stamp for a frame is written and awaited before the
 *  comments naming those ids are, so a crash in between leaves selectors to
 *  retry, never a comment pointing at an id no frame carries. A path that no
 *  longer resolves spends its selector and leaves a lost anchor (frame and
 *  snippet, no pin): HTML only drifts further, so retrying it would not help.
 *  A malformed selector, a frame that will not parse or a failed write is
 *  logged and left for the next boot; one bad row never stops the others.
 *  The comments are in memory and displayed throughout; pins appear as the
 *  stamps land, with the frames broadcast to anyone already in the room. */
export async function backfillElementIds(
  legacy: Map<string, string>,
): Promise<{ stamped: number; lost: number; failed: number }> {
  const byFrame = new Map<string, Array<{ comment: ElementComment; selector: string }>>()
  for (const [commentId, selector] of legacy) {
    /* its canvas's comments are read for it, and dropped again once the canvas is idle */
    const comment = await locateComment(commentId)
    /* whether its frame is still there is asked below, as its canvas opens (`store.loadFrame`) */
    if (!comment?.frameId) continue
    const list = byFrame.get(comment.frameId) ?? []
    list.push({ comment, selector })
    byFrame.set(comment.frameId, list)
  }
  const counts = { stamped: 0, lost: 0, failed: 0 }
  const { runCanvasWrite } = await canvasWrites()
  for (const [frameId, all] of byFrame)
    for (let at = 0; at < all.length; at += MAX_STAMPS_PER_WRITE) {
      const rows = all.slice(at, at + MAX_STAMPS_PER_WRITE)
      const found: Array<{ comment: ElementComment; id: string }> = []
      const lost: ElementComment[] = []
      /* one frame's canvas at a time; the idle sweep gives it back afterwards */
      const loaded = await store.loadFrame(frameId)
      if (!loaded) continue
      const leave = (err?: unknown) => {
        counts.failed += rows.length
        console.error(`[comments] element id backfill: frame ${frameId} not written, left for the next boot:`, err)
      }
      let written: ReturnType<typeof stampElementIds>
      try {
        /* through the canvas write entry, every stamp in one write, as an operation of its own:
         committed when this resolves, and then stored before any comment names the ids */
        written = await runOperation('element id backfill', loaded.canvasId, () =>
          runCanvasWrite(loaded.canvasId, {
            type: 'stamp-element-ids',
            frameId,
            selectors: rows.map((row) => row.selector.slice(0, MAX_ELEMENT_SELECTOR_CHARS)),
            ids: rows.map(() => newElementId()),
          }),
        )
        if (written?.frame) await persist.saveFrameNow(written.frame)
      } catch (err) {
        leave(err)
        continue
      }
      /* gone, mid-stream or refused: tried again at the next boot */
      if (!written) {
        leave('the frame is gone, being streamed into, or refused the write')
        continue
      }
      rows.forEach(({ comment }, i) => {
        const stamp = written.stamps[i]
        if (stamp && 'id' in stamp) found.push({ comment, id: stamp.id })
        else if (stamp && 'lost' in stamp) lost.push(comment)
        else {
          counts.failed++
          console.error(`[comments] element id backfill: comment ${comment.id} on frame ${frameId}:`, stamp?.error)
        }
      })
      try {
        for (const { comment, id } of found) {
          if (reanchored(comment)) continue
          comment.elementId = id
          await persist.saveCommentNow(comment)
          broadcast(comment.canvasId, { type: 'comment', comment })
          counts.stamped++
        }
        for (const comment of lost) {
          if (reanchored(comment)) continue
          await persist.saveCommentNow(comment)
          counts.lost++
        }
      } catch (err) {
        counts.failed += found.length + lost.length
        console.error(`[comments] element id backfill: frame ${frameId} not written, left for the next boot:`, err)
      }
    }
  return counts
}

/* a thread moved while the backfill awaited a write: the move replaced the
   comment in the log and saved its new anchor (spending the selector), so
   the object the backfill holds is stale and writing it would undo the move */
function reanchored(comment: ElementComment): boolean {
  return loadedComment(comment.id) !== comment
}

/** The element ids of several positional selectors in one frame (the boot backfill): every
 *  stamp made into the frame's HTML, then one annotation write, shown to the room when its
 *  operation commits, like every write. Per selector, in order: its id, `lost` where the path no
 *  longer resolves, or the error that stopped it. `frame` is the frame as written; absent when
 *  nothing needed writing. Undefined when the frame is gone, is being streamed into, or the
 *  write was refused. Durable once its row is stored: the caller stores it after the commit. */
export function stampElementIds(
  frameId: string,
  selectors: readonly string[],
  /** the id to write for each selector (the caller mints them); fresh ones without */
  ids?: readonly string[],
): { frame?: Frame; stamps: StampOutcome[] } | undefined {
  const frame = store.getFrame(frameId)
  if (!frame || isFrameStreaming(frameId)) return undefined
  const { html, stamps } = stampAll(frame.html, selectors, ids)
  if (html === frame.html) return { stamps }
  const next = store.updateFrame(frameId, { html }, frame.updatedBy, { annotation: true })
  if (!next) return undefined
  /* sent when the write's operation commits (broadcast waits for it) */
  broadcast(next.canvasId, {
    type: 'frame:updated',
    frame: next,
    actor: resolveActor({ name: next.updatedBy, kind: 'user' }),
  })
  return { frame: next, stamps }
}

/** The canvas write entry (server/canvasWrites.ts), which imports this module: reached when a
 *  write is made rather than imported, so neither module ever loads the other half-loaded. */
const canvasWrites = () => import('../canvasWrites.ts')

export function forgetStamps(frameId: string) {
  dropKey(unsavedStamps, frameId)
}
