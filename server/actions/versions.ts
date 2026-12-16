import { nanoid } from 'nanoid'
import { agentKeyOf } from '../../shared/agentIdentity.ts'
import type { Actor, Frame } from '../../shared/types.ts'
import { setKey, stored } from './effects.ts'

/* ------------------------------------------------------------------ */
/* Design history: a frame's HTML history is kept per BURST of edits,  */
/* not per write — a stream's chunks, an agent's tweak right after its  */
/* redesign, a human typing in the Inspector are each one burst. What  */
/* gets snapshotted is the state a burst starts from (where the burst  */
/* before it ended), so an agent's one-shot replace or stream can never */
/* leave itself as the only copy of a design. A full replace always    */
/* opens a burst; a small tweak joins the open one when the same actor */
/* made it within BURST_IDLE_MS. An agent's tweak opens one anyway once */
/* AGENT_VERSION_MS have passed since this frame last filed a version,  */
/* so every edit an agent makes minutes apart can be restored away.    */
/* ------------------------------------------------------------------ */

interface Burst {
  actor: Actor
  /** when this actor last wrote the frame's HTML */
  lastAt: number
  /** when this frame last filed a version (since boot), if it has */
  filedAt?: number
}

export const bursts = new Map<string, Burst>()

// frameId -> the burst open on it
const BURST_IDLE_MS = 2 * 60_000

/** An agent's tweak files the state it replaced when no version of the frame was filed this
 *  recently. Short enough that edits an agent makes a step at a time stay undoable, long
 *  enough that a run of quick fixes is one version. */
export const AGENT_VERSION_MS = 30_000

/** What an HTML write is to the design history: `replace` always opens a burst and files the
 *  state it replaced; `tweak` (a small edit) joins the same actor's open burst, except that an
 *  agent's files once AGENT_VERSION_MS have passed since the frame last filed; `continue` (a
 *  stream's later chunks and its settling, a component re-rendered into the frame) joins the
 *  open burst by the people's rule alone. */
type HtmlChange = 'replace' | 'tweak' | 'continue'

type PriorState = Pick<Frame, 'id' | 'canvasId' | 'html' | 'width' | 'height' | 'updatedAt' | 'updatedBy'>

/** The store mutates frames in place, so what a write replaces has to be
 *  captured before the write. */
export function priorState(f: Frame): PriorState {
  const { id, canvasId, html, width, height, updatedAt, updatedBy } = f
  return { id, canvasId, html, width, height, updatedAt, updatedBy }
}

/** Record that `actor` has just replaced the frame's HTML (`change` says how, `HtmlChange`).
 *  A write that does not join the open burst starts a new one and files the state it
 *  replaced as a version. */
export function noteHtmlChange(prior: PriorState, actor: Actor, change: HtmlChange) {
  const open = bursts.get(prior.id)
  const now = Date.now()
  const sameBurst =
    change !== 'replace' &&
    open !== undefined &&
    agentKeyOf(open.actor) === agentKeyOf(actor) &&
    open.actor.kind === actor.kind &&
    now - open.lastAt < BURST_IDLE_MS
  const agentStep =
    change === 'tweak' &&
    actor.kind === 'agent' &&
    (open?.filedAt === undefined || now - open.filedAt >= AGENT_VERSION_MS)
  const joins = sameBurst && !agentStep
  const files = !joins && !!prior.html
  setKey(bursts, prior.id, { actor, lastAt: now, filedAt: files ? now : open?.filedAt })
  if (!files) return
  /* the open burst wrote this state; without one (first write since boot)
     the frame's own stamp is the best attribution there is, even though a
     move or rename since may have refreshed it */
  stored.saveFrameVersion({
    id: nanoid(10),
    frameId: prior.id,
    canvasId: prior.canvasId,
    html: prior.html,
    width: prior.width,
    height: prior.height,
    savedAt: open?.lastAt ?? prior.updatedAt,
    savedBy: open?.actor.name ?? prior.updatedBy,
    savedByKind: open?.actor.kind,
    htmlBytes: prior.html.length,
  })
}
