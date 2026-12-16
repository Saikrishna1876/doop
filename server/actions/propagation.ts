import { env } from '../env.ts'
import * as propagation from '../propagation.ts'
import { afterCommit } from '../journal.ts'
import { prepareFrameHtml, referencesComponent } from '../components.ts'
import { isDeleted, type ComponentDef } from '../../shared/components.ts'
import { store } from '../store.ts'
import * as persist from '../db/persist.ts'
import { withCanvasFaces } from '../canvasFaces.ts'
import { sameStored, storedHtml } from '../frameCompose.ts'
import { htmlLoaded } from '../frameHtml.ts'
import { storesCompactly } from '../frameRest.ts'
import type { Actor } from '../../shared/types.ts'
import { broadcastComponent } from './componentEvents.ts'
import { setKey, broadcast, logActivity, touch } from './effects.ts'
import { streams } from './playback.ts'
import { sameAtRestOrNot } from './components.ts'
import { priorState, noteHtmlChange } from './versions.ts'

export type PropagationReport = propagation.DrainReport

/** Propagation an operation still open has asked for: it enters the queue at the commit. */
const propagationAsked = new Map<string, true>()

/** Is this component waiting to be carried to frames of the canvas: in the queue, or asked
 *  for by the operation in progress and queued when it commits? */
export function propagationPending(canvasId: string, componentId: string): boolean {
  return propagationAsked.has(`${canvasId}:${componentId}`) || propagation.isPending(canvasId, 'propagate', componentId)
}

/** A frame write that changed a main. Every other frame using it that is in memory is
 *  rendered again in the background (server/propagation.ts); one that is not is rendered
 *  from the component when its page is read. With DOOP_DEFER_COMPONENT_PROPAGATION the
 *  frames in memory catch up on their own next write, or the next read of their page. */
export function propagateFromFrameWrite(
  canvasId: string,
  changed: ComponentDef[],
  actor: Actor,
  originFrameId: string,
) {
  if (env.DOOP_DEFER_COMPONENT_PROPAGATION) {
    for (const def of changed) broadcastComponent(canvasId, def, actor)
    return
  }
  queuePropagation(canvasId, changed, actor, originFrameId)
}

/** A main changed: tell the room now, and queue the frames in memory to be rendered again,
 *  one per tick (every frame, on a canvas whose frames live on an actor). Returns at once;
 *  nothing is read or rewritten here. `originFrameId` is the frame whose write this came
 *  from, which already has the change. */
export function queuePropagation(canvasId: string, changed: ComponentDef[], actor: Actor, originFrameId?: string) {
  for (const def of changed) broadcastComponent(canvasId, def, actor)
  /* nothing follows a deleted component: its instances keep the markup they have */
  const followed = changed.filter((def) => !isDeleted(def)).map((def) => def.id)
  const canvas = store.getCanvas(canvasId)
  const whole = propagationScope(canvasId) === 'all'
  const others = canvas?.frames.some((frame) => frame.id !== originFrameId && (whole || htmlLoaded(frame))) ?? false
  const asked = others ? followed.map((id) => `${canvasId}:${id}`) : []
  for (const key of asked) setKey(propagationAsked, key, true)
  /* queued with the commit: a refused write has asked for nothing */
  afterCommit(() => {
    for (const key of asked) propagationAsked.delete(key)
    propagation.enqueue('propagate', canvasId, followed, actor, { exceptFrameId: originFrameId })
  })
}

/** Which frames follow a changed main through the queue: the ones in memory, since a frame
 *  at rest holds references and is rendered from its components when read
 *  (server/frameRest.ts). */
function propagationScope(_canvasId: string): 'all' | 'loaded' {
  return 'loaded'
}

/** One frame's turn in the queue. Where what the frame stores is unchanged (its instances are
 *  references, and the component is what moved) it is rendered again in memory and the room
 *  shown the new rendering: no row, no version, and `updatedAt` stays, so a save in flight
 *  is not refused for it. Otherwise (an instance stored written out, a main built from
 *  what changed, a canvas on an actor, compact storage switched off) it is an ordinary
 *  write: history is filed and the room sees frame:updated. Sign-off stands either way,
 *  since the frame itself was not edited. A frame mid-stream catches up when its stream ends. */
export function propagateIntoFrame(
  canvasId: string,
  frameId: string,
  componentIds: string[],
  actor: Actor,
): propagation.FrameOutcome {
  const canvas = store.getCanvas(canvasId)
  const frame = store.getFrame(frameId)
  if (!canvas || !frame || frame.canvasId !== canvasId) return {}
  /* left memory since it was queued: rendered from its components when its page is next read */
  if (!htmlLoaded(frame)) return {}
  /* a one-shot reveal is only playback of what is already stored, so it updates like any frame */
  const followed = componentIds.filter((id) => !isDeleted(canvas.components?.find((def) => def.id === id)))
  if (streams.has(frame.id) || !followed.some((id) => referencesComponent(frame.html, id))) return {}
  const stamp = frame.updatedAt
  const prepared = prepareFrameHtml(canvas, frame.id, frame.html, actor.name, frame.html)
  /* a main in this frame that is built from what changed: its own instances are next */
  if (prepared.changed.length) queuePropagation(canvasId, prepared.changed, actor)
  /* the ordinary write's font pass too: a main that took up a library family
     brings its face along to every frame it reaches */
  const html = storedHtml(canvasId, withCanvasFaces(canvasId, prepared.html))
  const latest = store.getFrame(frameId)
  if (!latest) return {}
  /* written underneath the preparation: what was prepared is of an older frame */
  if (latest.updatedAt !== stamp) return { requeue: true }
  /* a change to the component's rules alone leaves the frame's source as it is (instances
     are marked with the revision their markup last changed at, `renderRev`): no row, no
     version, no message. The room restyles from the `component` message */
  if (sameStored(canvasId, html, latest.html)) return {}
  /* the comparison out of budget, or tripping on markup: the ordinary write below needs none */
  const sameSource = storesCompactly(canvas) && sameAtRestOrNot(html, latest.html, canvas.components ?? [])
  if (sameSource) {
    const rendered = store.rerenderFrame(latest.id, html)
    if (!rendered) return {}
    /* no row is written, so the write's own asset bookkeeping does not run: the images the
       frame shows are what agents are told it holds */
    afterCommit(() => persist.refreshAssetRefs(rendered))
    broadcast(canvasId, { type: 'frame:updated', frame: rendered, actor, rerender: true })
    return { touched: { id: rendered.id, name: rendered.name, approvalLost: false } }
  }
  const prior = priorState(latest)
  /* a component it uses changed, not the frame: sign-off stands (decided 2026-11-12) */
  const updated = store.updateFrame(latest.id, { html }, actor.name, { annotation: true })
  if (!updated) return {}
  noteHtmlChange(prior, actor, 'continue')
  broadcast(canvasId, { type: 'frame:updated', frame: updated, actor })
  return { touched: { id: updated.id, name: updated.name, approvalLost: false } }
}

function propagationDrained(canvasId: string, report: PropagationReport, actor: Actor) {
  if (!report.frames.length) return
  const names = report.components.flatMap((id) => {
    const def = store.getComponents(canvasId).find((candidate) => candidate.id === id)
    return def ? [`“${def.name}”`] : []
  })
  const lost = report.frames.filter((frame) => frame.approvalLost).length
  const count = report.frames.length
  logActivity(
    canvasId,
    actor,
    `updated ${names.join(', ')} in ${count} frame${count === 1 ? '' : 's'}${
      lost ? `; ${lost} approved frame${lost === 1 ? '' : 's'} now need${lost === 1 ? 's' : ''} review` : ''
    }`,
  )
  touch(canvasId, actor)
}

propagation.registerFrameTask('propagate', {
  scope: propagationScope,
  frame: propagateIntoFrame,
  drained: propagationDrained,
})
