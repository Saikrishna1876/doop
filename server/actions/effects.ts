import { nanoid } from 'nanoid'
import { afterCommit, detached, inTransaction, recordUndo } from '../journal.ts'
import * as persist from '../db/persist.ts'
import { colorFor } from '../../shared/types.ts'
import type { AgentBrand } from '../../shared/agentBrand.ts'
import { emitCanvasEvent } from '../events.ts'
import type {
  Actor,
  ActivityItem,
  AgentTask,
  DesignDecision,
  ElementComment,
  MemoryProposal,
  ServerMessage,
  TaskFeedback,
} from '../../shared/types.ts'

/**
 * Mutations shared by the REST API and the MCP tools. Every mutation
 * appends to the canvas activity log and broadcasts to the ws room.
 */

type Broadcast = (canvasId: string, msg: ServerMessage, excludeClientId?: string) => void

type AgentTouch = (
  canvasId: string,
  agent: Pick<Actor, 'name' | 'owner' | 'brand' | 'agentKey'>,
  frameId?: string | null,
  status?: string | null,
) => void

let send: Broadcast = () => {}

/* the canvases with a room open (server/index.ts): a notice for many canvases goes to those only */
export let openRooms: () => Iterable<string> = () => []

/* presence is a heartbeat, not a write: it is never queued, so a tool call that takes long
   shows its agent alive from its first moment */
export let agentTouch: AgentTouch = () => {}

export function wire(b: Broadcast, t: AgentTouch, rooms: () => Iterable<string> = () => []) {
  send = b
  agentTouch = t
  openRooms = rooms
}

/* ------------------------------------------------------------------ */
/* The write boundary (server/journal.ts). Inside an operation nothing  */
/* here leaves the process before the commit: a broadcast, a presence   */
/* touch, a database write, an event and a kick to another module all   */
/* queue, in order, and are dropped if the operation is refused (the   */
/* presence heartbeat alone is sent at once). What                     */
/* this module keeps in memory (its logs, streams, reveals, bursts) is  */
/* changed through the helpers below, which record how to put it back.  */
/* With no operation open each of these acts at once, as it always did. */
/* ------------------------------------------------------------------ */

export const broadcast: Broadcast = (canvasId, msg, excludeClientId) =>
  afterCommit(() => (excludeClientId === undefined ? send(canvasId, msg) : send(canvasId, msg, excludeClientId)))

/** The database writes of this module, each waiting for the commit. The row is read when
 *  it is written, so a record changed again before then is stored as it ended up. */
export const stored = {
  saveTask: (canvasId: string, task: AgentTask) => afterCommit(() => persist.saveTask(canvasId, task)),
  saveFeedback: (feedback: TaskFeedback) => afterCommit(() => persist.saveFeedback(feedback)),
  saveComment: (comment: ElementComment) => afterCommit(() => persist.saveComment(comment)),
  saveActivity: (canvasId: string, item: ActivityItem) => afterCommit(() => persist.saveActivity(canvasId, item)),
  saveDecision: (canvasId: string, decision: DesignDecision) =>
    afterCommit(() => persist.saveDecision(canvasId, decision)),
  saveProposal: (canvasId: string, proposal: MemoryProposal) =>
    afterCommit(() => persist.saveProposal(canvasId, proposal)),
  saveFrameVersion: (version: Parameters<typeof persist.saveFrameVersion>[0]) =>
    afterCommit(() => persist.saveFrameVersion(version)),
  saveGuidelineVersion: (...args: Parameters<typeof persist.saveGuidelineVersion>) =>
    afterCommit(() => persist.saveGuidelineVersion(...args)),
}

export const emitEvent: typeof emitCanvasEvent = (canvasId, event) =>
  afterCommit(() => emitCanvasEvent(canvasId, event))

/** Work for the resident agents (a card, feedback, an @mention) is in: they hear once it is
 *  committed, and start from nothing, never inside the request that queued it. Dynamic
 *  import: resident depends on this module. No-op without an API key. */
export function kickResident(canvasId: string, what: 'onFeedback' | 'onCardStopped' = 'onFeedback') {
  afterCommit(() =>
    detached(() => {
      import('../resident.ts').then((r) => r[what](canvasId)).catch(() => {})
    }),
  )
}

/** A record of one of the logs (a task, a comment, feedback) is about to be changed in
 *  place: its fields go back if the operation is undone. The object stays the same one,
 *  since runs hold on to the cards they claimed. */
export function edit<T extends object>(record: T): T {
  if (!inTransaction()) return record
  const before = { ...record }
  recordUndo(() => {
    for (const key of Object.keys(record)) if (!(key in before)) delete (record as Record<string, unknown>)[key]
    Object.assign(record, before)
  })
  return record
}

/** Put a new record at the head of a canvas's log, newest first, capped. */
export function prepend<T>(log: Map<string, T[]>, canvasId: string, record: T, cap = 100) {
  const had = log.has(canvasId)
  const list = log.get(canvasId) ?? []
  list.unshift(record)
  const dropped = list.length > cap ? list.splice(cap) : []
  log.set(canvasId, list)
  recordUndo(() => {
    const at = list.indexOf(record)
    if (at !== -1) list.splice(at, 1)
    list.push(...dropped)
    if (!had && !list.length && log.get(canvasId) === list) log.delete(canvasId)
  })
}

/** `map.set`, with the way back. */
export function setKey<K, V>(map: Map<K, V>, key: K, value: V) {
  const had = map.has(key)
  const before = map.get(key)
  map.set(key, value)
  recordUndo(() => {
    if (map.get(key) !== value) return
    if (had) map.set(key, before as V)
    else map.delete(key)
  })
}

/** `map.delete`, with the way back. */
export function dropKey<K, V>(map: Map<K, V>, key: K) {
  if (!map.has(key)) return
  const before = map.get(key) as V
  map.delete(key)
  recordUndo(() => {
    if (!map.has(key)) map.set(key, before)
  })
}

/** One line of a canvas's activity: stored, and sent to its room, once the operation commits.
 *  Nothing keeps it in memory: what is shown later is read back (`persist.readActivity`). */
export function logActivity(canvasId: string, actor: Actor, message: string, frameId?: string) {
  const item: ActivityItem = {
    id: nanoid(8),
    actorName: actor.name,
    actorKind: actor.kind,
    actorColor: actor.color,
    message,
    frameId,
    at: Date.now(),
  }
  stored.saveActivity(canvasId, item)
  broadcast(canvasId, { type: 'activity', item })
}

export function resolveActor(
  raw:
    | { name?: string; kind?: string; clientId?: string; owner?: string; brand?: AgentBrand; agentKey?: string }
    | undefined,
): Actor {
  const kind = raw?.kind === 'agent' ? 'agent' : raw?.kind === 'user' ? 'user' : 'agent'
  const name = raw?.name?.trim() || (kind === 'agent' ? 'AI Agent' : 'Anonymous')
  return {
    name,
    kind,
    color: colorFor(name),
    clientId: raw?.clientId,
    owner: raw?.owner,
    brand: raw?.brand,
    ...(kind === 'agent' && raw?.agentKey ? { agentKey: raw.agentKey } : {}),
  }
}

export function touch(canvasId: string, actor: Actor, frameId?: string | null) {
  if (actor.kind === 'agent') agentTouch(canvasId, actor, frameId)
}

/** Refresh an agent's presence without changing its frame or status. A model
 *  turn can stay silent longer than the presence TTL, and expiry fails the
 *  run's claimed cards as "disconnected" — resident runs beat this on a timer
 *  for as long as they are actually alive. */
export function heartbeatAgent(canvasId: string, actor: Actor) {
  touch(canvasId, actor)
}

/** Surface an agent's closing summary in the activity feed. */
export function agentSummary(canvasId: string, actor: Actor, text: string) {
  const clean = text.replace(/\s+/g, ' ').trim()
  if (!clean) return
  logActivity(canvasId, actor, `finished: “${clean.length > 220 ? clean.slice(0, 217) + '…' : clean}”`)
}
