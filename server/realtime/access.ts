import { WebSocket } from 'ws'
import { store } from '../store.ts'
import { connectionsAccess } from '../access.ts'
import { forgetPeopleAccess } from '../accessReads.ts'
import { roleAllows } from '../../shared/canvasRole.ts'
import { connectionFor, connections, openRooms } from './rooms.ts'
import { send, broadcast } from './delivery.ts'

/* After an access change (a share link, an invite, a workspace or folder): every connection in
   these rooms is decided again from one read of the canvases and one of the people, learns its
   new role (the editor goes read-only, or back), and anyone left with no access at all is
   disconnected rather than kept on the live feed. */
/* how many access changes each room was handed, and how many workspace-wide ones there were: a
   join that read across one reads again (`joinMark`) */
const accessChanges = new Map<string, number>()

let workspaceAccessChanges = 0

export function joinMark(canvasId: string): string {
  return `${accessChanges.get(canvasId) ?? 0}/${workspaceAccessChanges}`
}

export function refreshRoomRoles(...canvasIds: string[]): Promise<void> {
  const ids = new Set(canvasIds)
  for (const id of ids) accessChanges.set(id, (accessChanges.get(id) ?? 0) + 1)
  /* until each connection is decided again it is sent nothing: what the room sends meanwhile
     waits, and goes to it only if it may still see it */
  /* numbered now, before anything awaits: an older re-check still on its way leaves these
     connections to this one */
  const seq = ++rechecks
  for (const conn of connections())
    if (ids.has(conn.canvasId)) {
      conn.recheck = seq
      if (!held.has(conn.ws)) held.set(conn.ws, [])
    }
  return recheckConnections(canvasIds, seq).catch((error: unknown) => {
    /* a role must not outlive a change it could not read: the connections rejoin, and their join
       reads their access again */
    console.error('[access] room re-check failed; its connections rejoin', error)
    for (const conn of connections()) if (ids.has(conn.canvasId)) conn.ws.close(1011, 'access re-check failed')
  })
}

/* the messages for each connection whose access is being decided again (`refreshRoomRoles`) */
export const held = new Map<WebSocket, string[]>()

/** what one held connection may keep waiting; past it, it is closed and joins again */
export const MAX_HELD_CHARS = 8 * 1024 * 1024

export const heldChars = new Map<WebSocket, number>()

/** Send what a re-decided connection was held from, then let it through again. */
function release(ws: WebSocket) {
  const waiting = held.get(ws)
  held.delete(ws)
  heldChars.delete(ws)
  if (ws.readyState === WebSocket.OPEN) for (const data of waiting ?? []) ws.send(data)
}

/* A change made in the database itself has nobody to announce it: every 30 s every open room is
   decided again from one read of their canvases and one of their people. A connection hears only
   a role that changed. */
export const ACCESS_RECHECK_MS = 30_000

export async function recheckOpenAccess() {
  /* what this finds is what every request reads from now on: the people's cached access goes too,
     so a reconnect or a ticket asked for after a socket is closed reads the database */
  forgetPeopleAccess()
  const seq = ++rechecks
  for (const conn of connections()) conn.recheck = seq
  try {
    await recheckConnections([...openRooms()], seq, { quiet: true })
  } catch (error) {
    /* a connection an access change paused (`refreshRoomRoles`) is this check's to let through
       since it took its number: one it could not decide rejoins, and its join reads its access,
       rather than waiting, unheard, for a later check */
    for (const conn of connections())
      if (conn.recheck === seq && held.has(conn.ws)) conn.ws.close(1011, 'access re-check failed')
    throw error
  }
}

/* each re-check numbered as it starts: one that finishes after a newer one began for the same
   connection read an older state, and leaves the connection to the newer one */
let rechecks = 0

async function recheckConnections(canvasIds: readonly string[], seq: number, { quiet = false } = {}) {
  /* the change's own writes are queued by the time this reads */
  await new Promise((resolve) => setImmediate(resolve))
  const ids = new Set(canvasIds)
  /* a connection that joined meanwhile read its access after the change (its join checks) */
  const open = [...connections()].filter((conn) => ids.has(conn.canvasId) && conn.recheck === seq)
  const checked = open.flatMap((conn) => {
    const canvas = store.getCanvas(conn.canvasId)
    if (!canvas) held.delete(conn.ws)
    return canvas ? [{ conn, canvas, userId: conn.userId }] : []
  })
  const decided = await connectionsAccess(checked)
  checked.forEach(({ conn }, i) => {
    const { role, approver } = decided[i]!
    if (connectionFor(conn.ws) !== conn || conn.recheck !== seq) return
    if (!role) {
      /* held until the socket is gone (its close handler lets go), so nothing reaches it meanwhile */
      conn.ws.close(4403, 'no access')
      return
    }
    const unchanged = conn.role === role && conn.approver === (approver && !conn.silent)
    conn.role = role
    conn.approver = approver && !conn.silent
    release(conn.ws)
    if (quiet && unchanged) return
    send(conn.ws, { type: 'role', role, approver: conn.approver })
    /* the room now drops this visitor's editing messages, including the one
       that would clear their badge, so clear it for them */
    if (!roleAllows(role, 'edit') && conn.presence.activeFrameId) {
      conn.presence.activeFrameId = null
      broadcast(
        conn.canvasId,
        { type: 'editing', clientId: conn.presence.clientId, frameId: null },
        conn.presence.clientId,
      )
    }
  })
}

/* A canvas went private because its workspace keeps canvases to the team:
   open tabs drop the link level and the gallery listing they show, and link
   visitors lose the room. */
export function sharingClosed(canvasId: string): Promise<void> {
  broadcast(canvasId, { type: 'canvas:sharing-closed' })
  return refreshRoomRoles(canvasId)
}

export function invalidateWorkspaceAccess() {
  workspaceAccessChanges++
}
