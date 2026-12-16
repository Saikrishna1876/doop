import { landingPageOf } from '../componentLibrary.ts'
import { withWireComponents } from '../../shared/components.ts'
import { canvasPages, framePageId, openingPageId, pageFrames } from '../../shared/pages.ts'
import { store } from '../store.ts'
import * as actions from '../actions.ts'
import { beginOperation, endOperation } from '../workBudget.ts'
import type { Actor, Canvas, Frame, Presence, ServerMessage, WireCanvas, WireFrame } from '../../shared/types.ts'
import { carriesHtml, frameMeta, htmlLoaded } from '../frameHtml.ts'
import { legacyFrame, restyledFrames, type LegacyFrame, type SharedChange } from '../legacyFrames.ts'
import { type Conn, room, connectionFor, connRole } from './rooms.ts'
import { send } from './delivery.ts'

/** A frame's composed document for connections that cannot compose. Mid-stream or
 *  mid-playback the document is a prefix: nothing goes into a half-written top. */
export function legacyFrameOf<F extends WireFrame>(canvasId: string, frame: F): LegacyFrame<F> {
  return legacyFrame(store.getCanvas(canvasId), frame, { partial: actions.isFrameStreaming(frame.id) })
}

/** A frame as this connection is to get it: its source for a browser that composes,
 *  the composed document for one that does not (what it was sent is remembered). */
function frameFor<F extends WireFrame>(
  conn: Pick<Conn, 'composes' | 'sent' | 'canvasId'>,
  frame: F,
  composed: (frame: F) => LegacyFrame<F> = (source) => legacyFrameOf(conn.canvasId, source),
): F {
  if (conn.composes || !carriesHtml(frame)) return frame
  const legacy = composed(frame)
  conn.sent.set(frame.id, legacy.key)
  return legacy.frame
}

/** The canvas's tokens or a component's stylesheet changed, which writes no frame:
 *  connections that cannot compose are sent each frame whose document it changed, as a
 *  `frame:updated`. Only frames the change can reach are composed, once each
 *  (server/legacyFrames.ts); one the change also rewrote has gone out already. */
export function restyleForLegacy(canvasId: string, change: SharedChange, actor: Actor) {
  const legacy = [...room(canvasId)].filter((c) => !c.composes)
  const canvas = legacy.length ? store.getCanvas(canvasId) : undefined
  if (!canvas) return
  const streaming = (frame: Frame) => actions.isFrameStreaming(frame.id)
  for (const { frame, to } of restyledFrames(canvas, change, legacy, streaming))
    for (const conn of to) send(conn.ws, { type: 'frame:updated', frame, actor })
}

/** A frame on a page this browser has not loaded goes to it without its HTML
 *  (and so does one whose HTML the server does not hold): the browser reads
 *  that page whole when it opens it. */
export function forPages(conn: Conn, msg: ServerMessage, composed?: (frame: WireFrame) => LegacyFrame): ServerMessage {
  if (msg.type !== 'frame:created' && msg.type !== 'frame:updated') return msg
  const canvas = store.getCanvas(conn.canvasId)
  const pageId = canvas && framePageId(canvas, msg.frame as Frame)
  const sendsHtml = !conn.onDemand || (!!pageId && (conn.pages.has(pageId) || !conn.joinedPages.has(pageId)))
  if (sendsHtml && carriesHtml(msg.frame))
    return conn.composes ? msg : { ...msg, frame: frameFor(conn, msg.frame, composed) }
  return { ...msg, frame: frameMeta(msg.frame) }
}

/** The canvas as `init` sends it: every frame's metadata, and the HTML of the
 *  frames on `pageId` (`'all'`: every page, for a join from before page loading;
 *  `'none'`: no page) where the whole page is in memory. Those pages are listed in `loadedPageIds`; the
 *  browser asks for any other with `page:load`. */
export function canvasForInit(
  canvas: Canvas,
  pageId: string,
  conn: Pick<Conn, 'composes' | 'sent' | 'canvasId'>,
): { canvas: WireCanvas; loadedPageIds: string[] } {
  const asked = pageId === 'all' ? canvasPages(canvas).map((page) => page.id) : [pageId]
  const loaded = new Set(asked.filter((id) => store.isPageLoaded(canvas.id, id)))
  const frames = canvas.frames.map((frame) =>
    loaded.has(framePageId(canvas, frame)) ? frameFor(conn, frame) : frameMeta(frame),
  )
  return { canvas: { ...withWireComponents(canvas), frames }, loadedPageIds: [...loaded] }
}

/** The page a join opens on: the page of the frame the browser's URL links,
 *  else the page it names (or shows, on a rejoin), else the canvas's default
 *  (shared/pages.ts, the same rule the browser follows). */
export function joinPage(canvas: Canvas, msg: { pageId?: unknown; frameId?: unknown }): string {
  const search = new URLSearchParams()
  if (typeof msg.frameId === 'string') search.set('frame', msg.frameId)
  if (typeof msg.pageId === 'string') search.set('page', msg.pageId)
  return openingPageId({ ...canvas, landingPageId: landingPageOf(canvas) }, search.toString())
}

/** most pages one browser keeps in memory by showing them (a prototype's
 *  screens across pages, the editor's page) */
const MAX_SHOWN_PAGES = 20

/** The canvas's pages among those a `pages:shown` names. */
export function shownPages(canvasId: string, pageIds: unknown): Set<string> {
  const canvas = store.getCanvas(canvasId)
  if (!canvas || !Array.isArray(pageIds)) return new Set()
  const known = new Set(canvasPages(canvas).map((page) => page.id))
  return new Set(
    pageIds.filter((id): id is string => typeof id === 'string' && known.has(id)).slice(0, MAX_SHOWN_PAGES),
  )
}

/** `page:load`: read the page and send its frames whole. From the moment they
 *  are sent this browser gets the page's frames with their HTML, so nothing
 *  written after the read is missed: the room sends in order on one socket. */
export async function sendPage(conn: Conn, pageId: string): Promise<void> {
  const reading = beginOperation('room page:load', conn.canvasId)
  try {
    await readAndSendPage(conn, pageId)
  } finally {
    endOperation(reading)
  }
}

async function readAndSendPage(conn: Conn, pageId: string, attempt = 0): Promise<void> {
  const canvas = store.getCanvas(conn.canvasId)
  if (!canvas || !canvasPages(canvas).some((page) => page.id === pageId)) return
  try {
    await store.loadPages(conn.canvasId, [pageId])
  } catch (error) {
    console.error('[room] could not load a page', conn.canvasId, pageId, error)
    send(conn.ws, { type: 'page:failed', pageId })
    return
  }
  /* closed, or no longer allowed in, while the page was read */
  if (connectionFor(conn.ws) !== conn || !connRole(conn)) return
  const current = store.getCanvas(conn.canvasId)
  if (!current) return
  const frames = pageFrames(current, pageId)
  /* a frame moved onto the page meanwhile: read again */
  if (!frames.every(htmlLoaded)) {
    if (attempt < 3) return readAndSendPage(conn, pageId, attempt + 1)
    send(conn.ws, { type: 'page:failed', pageId })
    return
  }
  conn.pages.add(pageId)
  send(conn.ws, { type: 'page:frames', pageId, frames: frames.map((frame) => frameFor(conn, frame)) })
}

/* Agents show up in presence while they are actively calling tools. */
export interface AgentPresence extends Presence {
  lastSeen: number
}
