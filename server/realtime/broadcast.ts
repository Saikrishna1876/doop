import { WebSocket } from 'ws'
import { env } from '../env.ts'
import { withWireComponents } from '../../shared/components.ts'
import { canvasPages, framePageId } from '../../shared/pages.ts'
import { setImmediate as nextTurn } from 'node:timers/promises'
import { store } from '../store.ts'
import * as actions from '../actions.ts'
import { roomSendsHtml } from '../roomFrames.ts'
import type { Canvas, Frame, Presence, ServerMessage, WireCanvas, WireFrame } from '../../shared/types.ts'
import { carriesHtml, frameMeta, withHtml } from '../frameHtml.ts'
import { legacyFrame, legacyRestyles, type LegacyFrame } from '../legacyFrames.ts'
import { type Conn, room } from './rooms.ts'
import { send } from './delivery.ts'

/* What a signed-out guest is not sent: the team's conversation (comments,
   agent tasks and their feedback, the activity feed) and its memory. A guest
   sees the frames; the rest is for people with an account. */
const GUEST_HIDDEN: ReadonlySet<ServerMessage['type']> = new Set([
  'task',
  'feedback',
  'comment',
  'activity',
  'decision',
  'decision:deleted',
  'decision:capture',
  'proposal',
  'guidelines',
  /* an agent's status line is its task's summary (setAgentStatus) */
  'status',
] satisfies ServerMessage['type'][])

/** A presence as a guest sees it: without the status line, which carries
 *  the same task summary GUEST_HIDDEN keeps from them. */
export function guestPresence<P extends Presence>({ status: _status, ...presence }: P): Omit<P, 'status'> {
  return presence
}

/** A room message as a guest may see it, or null when it is withheld. */
function forGuest(msg: ServerMessage): ServerMessage | null {
  if (GUEST_HIDDEN.has(msg.type)) return null
  return msg.type === 'presence:join' ? { ...msg, presence: guestPresence(msg.presence) } : msg
}

export function broadcast(canvasId: string, msg: ServerMessage, excludeClientId?: string) {
  /* composed once for the connections that cannot compose, however many they are */
  let legacy: LegacyFrame | undefined
  const composed = (frame: WireFrame) => (legacy ??= legacyFrameOf(canvasId, frame))
  for (const c of room(canvasId)) {
    if (excludeClientId && c.presence.clientId === excludeClientId) continue
    const shown = c.userId ? msg : forGuest(msg)
    if (shown) send(c.ws, forPages(c, shown, composed))
  }
  if (msg.type === 'tokens' || msg.type === 'component')
    sharedChanges.set(canvasId, (sharedChanges.get(canvasId) ?? 0) + 1)
  if (msg.type === 'tokens') void restyleForLegacy(canvasId, { tokens: true }, msg.actor)
  if (msg.type === 'component') void restyleForLegacy(canvasId, { componentId: msg.id }, msg.actor)
  if (msg.type === 'frame:deleted') for (const c of room(canvasId)) c.sent.delete(msg.frameId)
}

/** A frame's composed document for connections that cannot compose. Mid-stream or
 *  mid-playback the document is a prefix: nothing goes into a half-written top. */
function legacyFrameOf<F extends WireFrame>(canvasId: string, frame: F): LegacyFrame<F> {
  return legacyFrame(store.getCanvas(canvasId), frame, { partial: actions.isFrameStreaming(frame.id) })
}

/** A frame as this connection is to get it: its source for a browser that composes,
 *  the composed document for one that does not (what it was sent is remembered). */
export function frameFor<F extends WireFrame>(
  conn: Pick<Conn, 'composes' | 'sent' | 'canvasId'>,
  frame: F,
  composed: (frame: F) => LegacyFrame<F> = (source) => legacyFrameOf(conn.canvasId, source),
): F {
  if (conn.composes || !carriesHtml(frame)) return frame
  const legacy = composed(frame)
  conn.sent.set(frame.id, legacy.key)
  return legacy.frame
}

function legacyViewers(id: string) {
  return [...room(id)].filter((c) => !c.composes && !c.frameViews && c.ws.readyState === WebSocket.OPEN)
}

/* The room learns of the edit immediately. Only clients that need the server
   to push complete documents wait for the worker. Re-read membership on delivery. */
const restyleForLegacy = legacyRestyles<Conn>({
  canvas: (id) => store.canvasIfLoaded(id),
  viewers: legacyViewers,
  streaming: (id) => actions.isFrameStreaming(id),
  send(frame, to, actor) {
    for (const conn of to) send(conn.ws, { type: 'frame:updated', frame, actor })
  },
  failed(id) {
    for (const c of legacyViewers(id)) c.ws.close(1011, 'could not refresh frame styles')
  },
})

/** A frame on a page this browser has not loaded goes to it without its HTML
 *  (and so does one whose HTML the server does not hold): the browser reads
 *  that page whole when it opens it. */
function forPages(conn: Conn, msg: ServerMessage, composed?: (frame: WireFrame) => LegacyFrame): ServerMessage {
  if (conn.frameViews && conn.frameViews !== 'source') {
    if (msg.type === 'component') return { type: 'views:invalidate', componentId: msg.id }
    if (msg.type === 'tokens') return { type: 'views:invalidate' }
  }
  if (msg.type !== 'frame:created' && msg.type !== 'frame:updated') return msg
  if (conn.frameViews) return { ...msg, frame: frameMeta(msg.frame) }
  const canvas = store.getCanvas(conn.canvasId)
  const pageId = canvas ? framePageId(canvas, msg.frame as Frame) : undefined
  const sendsHtml = roomSendsHtml(conn, pageId, actions.isFrameStreaming(msg.frame.id))
  if (sendsHtml && carriesHtml(msg.frame))
    return conn.composes ? msg : { ...msg, frame: frameFor(conn, msg.frame, composed) }
  return { ...msg, frame: frameMeta(msg.frame) }
}

/** The canvas as `init` sends it: every frame's metadata, and the HTML of the
 *  frames on `pageId` (`'all'`: every page, for a join from before page loading;
 *  `'none'`: no page) where the whole page is in memory. Those pages are listed in `loadedPageIds`; the
 *  browser asks for any other with `page:load`. A frame `composeAhead` composed is taken from
 *  `ahead` while that is still current. */
export function canvasForInit(
  canvas: Canvas,
  pageId: string,
  conn: Pick<Conn, 'composes' | 'sent' | 'canvasId' | 'frameViews'>,
  ahead?: ComposedAhead,
): { canvas: WireCanvas; loadedPageIds: string[] } {
  /* 'none': a browser that reads frames from the canvas's actor gets every frame's metadata alone */
  const asked = pageId === 'all' ? canvasPages(canvas).map((page) => page.id) : pageId === 'none' ? [] : [pageId]
  const loaded = new Set(asked.filter((id) => store.isPageLoaded(canvas.id, id)))
  const composed = composedAheadFor(canvas.id, ahead)
  const frames = canvas.frames.map((frame) =>
    loaded.has(framePageId(canvas, frame)) ? frameFor(conn, frame, composed) : frameMeta(frame),
  )
  const propertyWriter = env.DOOP_COMPACT_FRAME_STORAGE ? (canvas.frameStore ?? 'server') : undefined
  if (conn.frameViews && conn.frameViews !== 'source') {
    const { components: _defs, tokens: _tokens, tokenThemes: _themes, ...metadata } = canvas
    return { canvas: { ...metadata, frames }, loadedPageIds: [] }
  }
  return {
    canvas: { ...withWireComponents(canvas), frames, ...(propertyWriter ? { propertyWriter } : {}) },
    loadedPageIds: [...loaded],
  }
}

/** how many times the room heard a canvas's tokens or a component change: those are composed
 *  into every frame, so a frame composed before the last change is stale */
const sharedChanges = new Map<string, number>()

/** Frames composed for a join before it joins the room: by frame id, the source composed, the
 *  canvas's `sharedChanges` then, and what it gave. */
type ComposedAhead = Map<string, { source: string; shared: number; legacy: LegacyFrame<WireFrame> }>

/** how long `composeAhead` keeps passing over frames that changed while it composed; past it,
 *  on a canvas whose tokens change faster than it composes, `init` composes what is stale */
const COMPOSE_AHEAD_MS = 30_000

/** Compose the frames of a join from before page loading (the native apps) one per turn of the
 *  event loop, before `init`, so `canvasForInit` only gathers them. It composed every frame of
 *  the canvas in one synchronous pass, which held the event loop for seconds on a canvas of
 *  thousands of frames. Waiting for the next turn (a resolved promise would not do: Node runs
 *  every queued microtask before it reads any I/O) lets the requests and socket messages that
 *  queued meanwhile run between frames.
 *
 *  A frame whose HTML, or the canvas's tokens or components, changed while it composed is
 *  stale: it passes over those again, the same way, until a check finds none left, and that
 *  check is the last thing it does, so it returns with every frame current (or after
 *  `COMPOSE_AHEAD_MS`). The caller awaits nothing between this and `init`, so `init` composes
 *  nothing itself. A frame an agent is writing
 *  is left to `init` (composed as a prefix, it changes on every chunk). It stops once
 *  `cancelled` (the socket closed). Undefined for a join that composes or loads pages. */
export async function composeAhead(
  canvasId: string,
  onDemand: boolean,
  composes: boolean,
  cancelled: () => boolean,
): Promise<ComposedAhead | undefined> {
  if (onDemand || composes) return undefined
  const ahead: ComposedAhead = new Map()
  const deadline = Date.now() + COMPOSE_AHEAD_MS
  for (;;) {
    const stale = staleAhead(canvasId, ahead)
    if (!stale.length || Date.now() > deadline) break
    for (const id of stale) {
      await nextTurn()
      if (cancelled()) return ahead
      const frame = store.getCanvas(canvasId)?.frames.find((f) => f.id === id)
      if (!frame || !carriesHtml(frame) || actions.isFrameStreaming(id)) continue
      const shared = sharedChanges.get(canvasId) ?? 0
      ahead.set(id, { source: frame.html as string, shared, legacy: legacyFrameOf(canvasId, frame) })
    }
  }
  return ahead
}

/** the ids of the canvas's frames `ahead` holds no current composition of */
function staleAhead(canvasId: string, ahead: ComposedAhead): string[] {
  const shared = sharedChanges.get(canvasId) ?? 0
  const stale: string[] = []
  for (const frame of store.getCanvas(canvasId)?.frames ?? []) {
    if (!carriesHtml(frame) || actions.isFrameStreaming(frame.id)) continue
    const hit = ahead.get(frame.id)
    if (!hit || hit.source !== frame.html || hit.shared !== shared) stale.push(frame.id)
  }
  return stale
}

/** `frameFor`'s composer for `init`: a frame composed ahead while its source and the canvas's
 *  tokens and components are what they were then (its other fields as they are now), any other
 *  composed now. */
function composedAheadFor(
  canvasId: string,
  ahead: ComposedAhead | undefined,
): (frame: WireFrame) => LegacyFrame<WireFrame> {
  const shared = sharedChanges.get(canvasId) ?? 0
  return (frame) => {
    const hit = ahead?.get(frame.id)
    const current = hit && hit.source === frame.html && hit.shared === shared && !actions.isFrameStreaming(frame.id)
    if (!current) return legacyFrameOf(canvasId, frame)
    const html = hit.legacy.frame.html as string
    return { key: hit.legacy.key, frame: html === hit.source ? frame : withHtml(frame as Frame, html) }
  }
}
