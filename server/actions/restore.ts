import { atomic } from '../journal.ts'
import { store } from '../store.ts'
import * as persist from '../db/persist.ts'
import type { Actor, Frame } from '../../shared/types.ts'
import { prepareWrite } from './components.ts'
import { finishStream } from './streams.ts'
import { finishReveal } from './playback.ts'
import { priorState, noteHtmlChange } from './versions.ts'
import { broadcast, logActivity, touch } from './effects.ts'
import { propagateFromFrameWrite } from './propagation.ts'

export type RestoredFrame = {
  frame: Frame
  /** the complete state the restore replaced — a client mid-reveal only
   *  holds a partial copy, so this is what its undo must put back */
  replaced: Pick<Frame, 'html' | 'width' | 'height'>
}

/** Put a frame back to one of its recorded versions (HTML and size; the name
 *  and position stay). null = no such version on this frame. The state being
 *  replaced is filed as a version first, so a restore is itself reversible. */
export const restoreFrameVersion = atomic(async function restoreFrameVersion(
  frameId: string,
  versionId: string,
  actor: Actor,
): Promise<RestoredFrame | null | undefined> {
  const version = await persist.getFrameVersion(frameId, versionId)
  if (!version) return null
  const before = store.getFrame(frameId)
  if (!before) return undefined
  const replaced = { html: before.html, width: before.width, height: before.height }
  /* a version is stored as a frame's row is, its instances as references: rendered from the
     components as they are now, then written like any other document */
  const html = store.wakeHtml(before.canvasId, version.html, frameId)
  if (before.html === html && before.width === version.width && before.height === version.height)
    return { frame: before, replaced }
  /* prepared first: a refusal (the work budget) must find the frame's stream as it was */
  const prepared = prepareWrite(before.canvasId, frameId, html, before.html, actor.name)
  /* whoever restores takes over: any live stream or playback ends */
  finishStream(frameId, false)
  finishReveal(frameId)
  const prior = priorState(before)
  const patch = { html: prepared.html, width: version.width, height: version.height }
  const frame = store.updateFrame(frameId, patch, actor.name)
  if (!frame) return undefined
  noteHtmlChange(prior, actor, 'replace')
  broadcast(frame.canvasId, { type: 'frame:updated', frame, actor })
  if (prepared.changed.length) propagateFromFrameWrite(frame.canvasId, prepared.changed, actor, frameId)
  logActivity(frame.canvasId, actor, `restored “${frame.name}” to an earlier version by ${version.savedBy}`, frame.id)
  touch(frame.canvasId, actor, frame.id)
  return { frame, replaced }
})
