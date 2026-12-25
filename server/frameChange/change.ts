import { isDeepStrictEqual } from 'node:util'
import type { ComponentDef } from '../../shared/components.ts'
import type { CanvasSupplies } from '../../shared/frameCommands.ts'
import type { Canvas, Frame } from '../../shared/types.ts'
import { isActorCanvas } from '../actorCanvasRegistry.ts'
import { sameDefinitions } from '../actorRender.ts'
import { canvasSupplies } from '../canvasFaces.ts'
import { htmlKey, keepWrittenHtml } from '../frameHtml.ts'
import { RetryLaterError } from '../retryLater.ts'
import { store } from '../store.ts'
import { chargeWorkerWork, currentOperation, noteCanvas, WorkBudgetError } from '../workBudget.ts'
import type { FrameTurn } from '../propagation.ts'
import { workerError, type WorkerReply } from '../workerOperation.ts'
import type { JobInput, JobName, JobOutput } from './jobs.ts'
import { runJob, type Lane } from './run.ts'

/** What a change is worked out from, at one moment. */
export interface Basis {
  canvas: Canvas
  /** left out for a frame that is not made yet */
  frame?: Frame
  defs: ComponentDef[]
  supplies: CanvasSupplies
}

export interface FrameChange<Name extends JobName, Result> {
  canvasId: string
  frameId?: string
  job: Name
  lane: Lane
  /** what the job needs, read on the main thread */
  input: (basis: Basis) => JobInput<Name>
  /** the input again with what the job found missing from it; nothing when it had all it needs */
  complete?: (output: JobOutput<Name>, input: JobInput<Name>) => JobInput<Name> | undefined
  /** Puts the result in the store. It is called only while everything the result was worked out from still stands,
   *  and must be synchronous, so that nothing can come between that check and the write. */
  commit: (output: JobOutput<Name>, basis: Basis) => Result
  /** the frame or its canvas was deleted: there is nothing left to change */
  gone: () => Result
  /** The job reads the frame alone, so a change to the canvas's components, tokens or fonts does not overtake it */
  frameAlone?: boolean
  /** `commit` writes nothing: also for a canvas whose actor does its writing */
  readOnly?: boolean
  /** Something changed meanwhile, so the work is done again from how things are now. Throws where the change must
   *  not be made any more. */
  overtaken?: () => void
  /** the background queue's turn this is, which can end before the work does: nothing is written then */
  turn?: FrameTurn
}

/** A canvas kept changing faster than a change to it could be worked out. Nothing was written. */
export class CanvasBusyError extends RetryLaterError {
  constructor() {
    super('The canvas kept changing while this was being saved, and nothing was written. Try again in a moment.')
    this.name = 'CanvasBusyError'
  }
}

const ATTEMPTS = 3

/**
 * How a change that takes heavy work on frame HTML is made: read what it depends on, work it out on a worker, check
 * that all of that still stands, commit. The main thread never does the work itself, not even when it was overtaken.
 */
export async function changeFrames<Name extends JobName, Result>(change: FrameChange<Name, Result>): Promise<Result> {
  const { canvasId, frameId } = change
  noteCanvas(canvasId)
  for (let attempt = 0; ; attempt++) {
    const basis = basisOf(canvasId, frameId)
    if (!basis) return change.gone()
    if (attempt === ATTEMPTS) throw new CanvasBusyError()
    const stands = watch(basis, change.frameAlone)
    const output = await workOut(change, change.input(basis))
    change.turn?.signal.throwIfAborted()
    if (!change.readOnly && (isActorCanvas(canvasId) || store.canvasIfLoaded(canvasId)?.frameStore === 'actor'))
      throw new Error(`Canvas ${canvasId} moved to an actor while a change to it was worked out`)
    if (stands()) {
      const prior = priorOf(output)
      if (basis.frame && prior !== undefined) keepWrittenHtml(basis.frame, prior)
      return change.commit(output, basis)
    }
    change.overtaken?.()
  }
}

async function workOut<Name extends JobName>(
  change: Pick<FrameChange<Name, unknown>, 'canvasId' | 'job' | 'lane' | 'complete' | 'turn'>,
  input: JobInput<Name>,
): Promise<JobOutput<Name>> {
  const output = await jobOutput(change.canvasId, change.job, input, change.lane, change.turn)
  const completed = change.complete?.(output, input)
  return completed ? workOut(change, completed) : output
}

/** What a job answers, its work charged to the operation in progress. By itself, for work that changes nothing. */
export async function jobOutput<Name extends JobName>(
  canvasId: string,
  job: Name,
  input: JobInput<Name>,
  lane: Lane,
  turn?: FrameTurn,
): Promise<JobOutput<Name>> {
  const reply: WorkerReply<JobOutput<Name>> = await runJob(job, input, lane, turn)
  chargeWorkerWork(reply)
  if (reply.ok) return reply.output
  if (reply.reason) throw new WorkBudgetError(currentOperation()?.name ?? 'change a frame', canvasId, reply.reason)
  throw workerError(reply)
}

/** The frame before the change, where the job had to write it out (`writtenOut`, server/workerDocument.ts). */
function priorOf(output: unknown): string | undefined {
  const { prior } = Object(output) as { prior?: string }
  return prior
}

function basisOf(canvasId: string, frameId: string | undefined): Basis | undefined {
  const canvas = store.getCanvas(canvasId)
  const frame = frameId === undefined ? undefined : store.getFrame(frameId)
  if (!canvas || (frameId !== undefined && !frame)) return undefined
  /* token edits change live objects, so what they were is kept as a copy */
  return { canvas, frame, defs: [...(canvas.components ?? [])], supplies: structuredClone(canvasSupplies(canvas)) }
}

/** Remembers how things are now, and says later whether they still are. */
function watch({ canvas, frame, defs, supplies }: Basis, frameAlone = false): () => boolean {
  const version = frame && versionOf(frame)
  return () =>
    store.canvasIfLoaded(canvas.id) === canvas &&
    (!frame || (store.getFrame(frame.id) === frame && isDeepStrictEqual(versionOf(frame), version))) &&
    (frameAlone ||
      (sameDefinitions(canvas.components ?? [], defs) && isDeepStrictEqual(canvasSupplies(canvas), supplies)))
}

/** Its HTML too: a component change renders a frame again without moving its stamp. */
function versionOf(frame: Frame) {
  return { stamp: frame.updatedAt, html: htmlKey(frame) }
}
