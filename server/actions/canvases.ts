import { afterCommit, atomic } from '../journal.ts'
import { store } from '../store.ts'
import * as persist from '../db/persist.ts'
import { accessWrite } from '../accessReads.ts'
import * as thumbs from '../thumbs.ts'
import { forgetLibrary } from '../componentLibrary.ts'
import type { Actor } from '../../shared/types.ts'
import { dropKey, broadcast, logActivity } from './effects.ts'
import { bursts } from './versions.ts'
import { taskLog, feedbackLog } from './taskLog.ts'
import { commentLog } from './commentLog.ts'
import { decisionLog, proposalLog } from './memory.ts'

/** Remove a canvas with everything attached to it; viewers are told to leave. Its row and invites
 *  go first, awaited (`persist.deleteCanvasRow`), so nobody keeps access to it; when Postgres does
 *  not take that, nothing changes and the error goes to the caller (AccessNotSaved). */
export async function deleteCanvas(canvasId: string): Promise<boolean> {
  if (!store.getCanvas(canvasId)) return false
  await accessWrite(persist.deleteCanvasRow(canvasId))
  return dropCanvas(canvasId)
}

/** A canvas whose row is deleted already: the copy this server holds goes, and its viewers are told
 *  to leave. False when the server does not hold it. */
export const dropCanvas = atomic(function dropCanvas(canvasId: string): boolean {
  const c = store.deleteCanvas(canvasId)
  forgetLibrary(canvasId)
  if (!c) return false
  for (const f of c.frames) {
    afterCommit(() => thumbs.purge(f.id))
    dropKey(bursts, f.id)
  }
  broadcast(canvasId, { type: 'canvas:deleted' })
  dropKey(taskLog, canvasId)
  dropKey(feedbackLog, canvasId)
  dropKey(commentLog, canvasId)
  dropKey(decisionLog, canvasId)
  dropKey(proposalLog, canvasId)
  return true
})

/** "Set as thumbnail": the frame the canvas is previewed by on dashboards, or
 *  null to go back to the default (its first frame). Undefined when the canvas
 *  or the frame on it is gone. */
export function setCanvasThumbnail(canvasId: string, frameId: string | null, actor: Actor) {
  const canvas = store.setThumbnail(canvasId, frameId)
  if (!canvas) return undefined
  broadcast(canvasId, { type: 'canvas:thumbnail', frameId, actor })
  const frame = frameId ? store.getFrame(frameId) : undefined
  logActivity(
    canvasId,
    actor,
    frame ? `set “${frame.name}” as the canvas thumbnail` : 'reset the canvas thumbnail',
    frame?.id,
  )
  return canvas
}

export function renameCanvas(canvasId: string, name: string, actor: Actor) {
  /* the same name changes nothing, so nobody is told it did */
  const current = store.getCanvas(canvasId)
  if (current?.name === name) return current
  const canvas = store.renameCanvas(canvasId, name)
  if (!canvas) return undefined
  broadcast(canvasId, { type: 'canvas:renamed', name, actor })
  logActivity(canvasId, actor, `renamed the canvas to “${name}”`)
  return canvas
}
