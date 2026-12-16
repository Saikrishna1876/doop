import { WebSocket } from 'ws'
import { store } from '../store.ts'
import { type CanvasRole } from '../../shared/canvasRole.ts'
import type { Presence, ServerMessage } from '../../shared/types.ts'
import { type SentFrames } from '../legacyFrames.ts'
import { broadcast } from './delivery.ts'

/* ------------------------------------------------- realtime rooms */

export interface Conn {
  ws: WebSocket
  canvasId: string
  /** the session's user. Unset for a signed-out guest on a link-shared canvas. */
  userId?: string
  /** what it may do on the canvas, read when it joined and again whenever its access changes
   *  (`refreshRoomRoles`), so a link changed mid-visit takes effect without a reconnect */
  role: CanvasRole
  /** may it mark frames approved (never a silent connection) */
  approver: boolean
  /** the newest access re-check that started for it (`recheckConnections`) */
  recheck?: number
  presence: Presence
  /** an admin viewing as someone else: receives updates, emits nothing.
   *  Showing their borrowed identity as a live cursor would tell the room
   *  the owner is here when they aren't. */
  silent?: boolean
  /** the pages whose frames this browser was sent with their HTML (`init`,
   *  `page:frames`): it gets their frames' HTML from then on */
  pages: Set<string>
  /** the canvas's pages when it joined: of these, only `pages` come with HTML.
   *  A page made since holds nothing the browser was not sent, so it comes whole */
  joinedPages: Set<string>
  /** the pages this browser shows (`pages:shown`; the page it joined on until
   *  it says): their HTML stays in memory (store.evictIdle). A page it only
   *  read (`page:load` for an export or an undo) is not one of them */
  shown: Set<string>
  /** the browser reads pages as it opens them (its join said `pagesOnDemand`).
   *  One from before (an open tab on an older bundle, the native apps) is sent
   *  the whole canvas and every frame's HTML, as it always was */
  onDemand: boolean
  /** the browser composes frames itself from the canvas's tokens and components
   *  (its join said `composesFrames`), so it is sent each frame's source. One that
   *  did not say so (the native apps, a tab on an older bundle) renders exactly the
   *  HTML it is sent: it gets every frame composed, and again whenever the tokens or
   *  a component's stylesheet change (`restyleForLegacy`) */
  composes: boolean
  /** legacy connections only: a key of what the canvas supplied to each frame's document
   *  when it was last sent (server/legacyFrames.ts), so a shared-style change sends just
   *  the frames it restyles */
  sent: SentFrames
}

/* What a signed-out guest is not sent: the team's conversation (comments,
   agent tasks and their feedback, the activity feed) and its memory. A guest
   sees the frames; the rest is for people with an account. */
const GUEST_HIDDEN: ReadonlySet<ServerMessage['type']> = new Set([
  'task',
  'feedback',
  'comment',
  'activity',
  'decision',
  'proposal',
  'reference',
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
export function forGuest(msg: ServerMessage): ServerMessage | null {
  if (GUEST_HIDDEN.has(msg.type)) return null
  return msg.type === 'presence:join' ? { ...msg, presence: guestPresence(msg.presence) } : msg
}

export const joining = new WeakSet<WebSocket>()
const conns = new Map<WebSocket, Conn>()

/* Cursor and frame broadcasts visit only this canvas's connections. Both indexes change
   together in joinConnection and leaveConnection. */
const byCanvas = new Map<string, Set<Conn>>()
const emptyRoom: ReadonlySet<Conn> = new Set()

export function room(canvasId: string): ReadonlySet<Conn> {
  return byCanvas.get(canvasId) ?? emptyRoom
}

/** The canvases with a room open: what a notice for many canvases goes to. */
export function openRooms(): Set<string> {
  return new Set(byCanvas.keys())
}

/** The role one room connection holds (null once its canvas is gone): decided when it joined,
 *  and again whenever its access changes (`refreshRoomRoles`), never per message. */
export function connRole(conn: Conn): CanvasRole | null {
  return store.getCanvas(conn.canvasId) ? conn.role : null
}

export function connectionFor(ws: WebSocket): Conn | undefined {
  return conns.get(ws)
}

export function connections(): IterableIterator<Conn> {
  return conns.values()
}

export function joinConnection(conn: Conn): void {
  if (conns.has(conn.ws)) throw new Error('socket already joined')
  conns.set(conn.ws, conn)
  let members = byCanvas.get(conn.canvasId)
  if (!members) byCanvas.set(conn.canvasId, (members = new Set()))
  members.add(conn)
}

export function leaveConnection(ws: WebSocket): Conn | undefined {
  const conn = conns.get(ws)
  if (!conn) return
  conns.delete(ws)
  const members = byCanvas.get(conn.canvasId)!
  members.delete(conn)
  if (!members.size) byCanvas.delete(conn.canvasId)
  return conn
}

/** A changed profile photo reaches every room the person is in: their
 *  presence is re-announced with the new face (a join for a known clientId
 *  is an update on the client). */
export function refreshPresenceImage(userId: string, image: string | undefined): void {
  for (const conn of conns.values()) {
    if (conn.userId !== userId || conn.silent) continue
    conn.presence = { ...conn.presence, image }
    broadcast(conn.canvasId, { type: 'presence:join', presence: conn.presence }, conn.presence.clientId)
  }
}
