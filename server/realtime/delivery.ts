import { WebSocket } from 'ws'
import type { ServerMessage, WireFrame } from '../../shared/types.ts'
import { type LegacyFrame } from '../legacyFrames.ts'
import { held, heldChars, MAX_HELD_CHARS } from './access.ts'
import { legacyFrameOf, forPages, restyleForLegacy } from './pages.ts'
import { room, forGuest } from './rooms.ts'

export function send(ws: WebSocket, msg: ServerMessage) {
  if (ws.readyState !== WebSocket.OPEN) return
  const waiting = held.get(ws)
  if (!waiting) return ws.send(JSON.stringify(msg))
  const data = JSON.stringify(msg)
  const chars = (heldChars.get(ws) ?? 0) + data.length
  /* too much waiting (a long stream while the database is slow): it rejoins rather than piling up */
  if (chars > MAX_HELD_CHARS) {
    held.set(ws, [])
    heldChars.delete(ws)
    ws.close(1011, 'access re-check took too long')
    return
  }
  heldChars.set(ws, chars)
  waiting.push(data)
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
  if (msg.type === 'tokens') restyleForLegacy(canvasId, { tokens: true }, msg.actor)
  if (msg.type === 'component') restyleForLegacy(canvasId, { componentId: msg.id }, msg.actor)
  if (msg.type === 'frame:deleted') for (const c of room(canvasId)) c.sent.delete(msg.frameId)
}
