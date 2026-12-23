import { isDeepStrictEqual } from 'node:util'
import { repairEscapedHtml } from '../shared/escapedHtml.ts'
import type { Frame } from '../shared/types.ts'
import type { EditFrameHtmlCommand, EditFrameHtmlResult, WriteFrameCommand } from './canvasWrites.ts'
import { sameDefinitions } from './actorRender.ts'
import { isActorCanvas } from './actorCanvasRegistry.ts'
import { canvasSupplies } from './canvasFaces.ts'
import { streamState } from './actions/playback.ts'
import { updateFrame } from './actions/frames.ts'
import type editFrame from './editFrameWorker.ts'
import { loadedHtmlLength } from './frameHtml.ts'
import { editAgentFrame, patchFrame } from './framePatch.ts'
import { frameThread, WORKER_THRESHOLD } from './frameThread.ts'
import { describeInlineData } from './inlineData.ts'
import { store } from './store.ts'
import { chargeWorkerWork, currentOperation, noteCanvas, WorkBudgetError } from './workBudget.ts'
import { WriteRefusedError } from './writeRefusal.ts'

type Input = Parameters<typeof editFrame>[0]
type Reply = ReturnType<typeof editFrame>
type Result = NonNullable<Extract<Reply, { ok: true }>['output']>
const worker = new URL('./editFrameWorker.ts', import.meta.url)
const render = frameThread<Input, Reply>(worker)
// A burst of agent edits must not hold up a browser typing into another frame.
const save = frameThread<Input, Reply>(worker)

export function editWithWorker(
  frame: Frame,
  command: EditFrameHtmlCommand,
  local: () => EditFrameHtmlResult,
): EditFrameHtmlResult | Promise<EditFrameHtmlResult> {
  const { frameId, actor, find, replace } = command
  const change = { find, replace, agent: actor.kind === 'agent' }
  return prepare<EditFrameHtmlResult>(frame, actor.name, change, local, (output) => {
    if (!output.ok) {
      if (output.inline) return { ok: false, inline: describeInlineData(output.inline, command.inline)! }
      return output
    }
    const written = updateFrame(frameId, {}, actor, { preparedEdit: output })
    return written ? { ok: true, frame: written } : { ok: false, missing: true }
  })
}

export function saveWithWorker(
  frame: Frame,
  command: WriteFrameCommand,
  commit: (prepared?: Extract<Result, { ok: true }>) => Frame | undefined,
) {
  const incoming = command.patch.html
  if (incoming === undefined) return commit()
  return prepare(frame, command.actor.name, { incoming }, commit, (output) => {
    if (!output.ok) throw new Error('Unexpected match result for a whole document')
    return commit(output)
  })
}

/** Prepare expensive edits on private inputs. A stream needs the live writer's
 * ownership checks. A library lookup or external main needs the store. */
function prepare<T>(
  frame: Frame,
  by: string,
  change: Input['change'],
  local: () => T,
  commit: (output: Exclude<Result, { refused: string }>) => T,
  retry = true,
): T | Promise<T> {
  const { canvasId, id: frameId } = frame
  const canvas = store.getCanvas(canvasId)
  const size = 'incoming' in change ? change.incoming.length : Math.max(change.find.length, change.replace.length)
  if (!canvas || streamState(frameId) || Math.max(loadedHtmlLength(frame), size) < WORKER_THRESHOLD) return local()

  noteCanvas(canvasId)
  const incoming = 'incoming' in change ? change.incoming : editAgentFrame(frame, change.find, change.replace)
  const refuseUnclosed = 'agent' in change && change.agent
  const patched =
    incoming !== undefined && patchFrame(canvas, frame, repairEscapedHtml(incoming), by, { refuseUnclosed })
  if (patched) return commit({ ok: true, saved: [], icons: undefined, ...patched })
  const html = frame.html
  const stamp = frame.updatedAt
  const defs = [...(canvas.components ?? [])]
  const supplies = structuredClone(canvasSupplies(canvas))
  const run = 'incoming' in change ? save : render
  return run({ canvasId, frameId, html, by, change, defs, supplies }).then((reply): T | Promise<T> => {
    chargeWorkerWork(reply)
    if (!reply.ok) {
      if (reply.reason) throw new WorkBudgetError(currentOperation()?.name ?? 'edit frame HTML', canvasId, reply.reason)
      throw new Error(reply.message)
    }
    if (isActorCanvas(canvasId) || store.getCanvas(canvasId)?.frameStore === 'actor')
      throw new Error('Canvas moved to an actor during frame edit')
    const current = store.getFrame(frameId)
    if (!current || current.canvasId !== canvasId || store.getCanvas(canvasId) !== canvas || streamState(frameId))
      return local()
    // A whole document cannot be rematched against a different version. Recheck the save immediately.
    if ('incoming' in change && (current !== frame || frame.updatedAt !== stamp)) return local()
    // A rerender can change HTML without advancing updatedAt. Refusals go stale too.
    if (
      current !== frame ||
      frame.updatedAt !== stamp ||
      frame.html !== html ||
      !sameDefinitions(canvas.components ?? [], defs) ||
      !isDeepStrictEqual(canvasSupplies(canvas), supplies)
    )
      return retry ? prepare(current, by, change, local, commit, false) : local()
    const output = reply.output
    if (!output) return local()
    if ('refused' in output) throw new WriteRefusedError(output.refused)
    return commit(output)
  })
}
