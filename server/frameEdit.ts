import { findComponent, USE_TAG } from '../shared/components.ts'
import { repairEscapedHtml } from '../shared/escapedHtml.ts'
import { newInlineData, type InlineData, type Surface } from '../shared/inlineData.ts'
import { nestedRefs } from '../shared/libraryCommands.ts'
import type { Actor, Canvas, Frame } from '../shared/types.ts'
import { refusesUnclosed, updateFrame, type PreparedEdit } from './actions/frames.ts'
import type {
  CreateFrameCommand,
  EditFrameHtmlCommand,
  EditFrameHtmlResult,
  InlineRefusal,
  WriteFrameCommand,
} from './canvasWrites.ts'
import { findInLibraries } from './componentLibrary.ts'
import { writeStoreFor } from './components.ts'
import { changeFrames, type Basis } from './frameChange/change.ts'
import type { EditInput } from './frameChange/editFrame.ts'
import type { JobOutput } from './frameChange/jobs.ts'
import type { Lane } from './frameChange/run.ts'
import { keepWrittenHtml, loadedHtmlLength } from './frameHtml.ts'
import { mapAtHand } from './frameMaps.ts'
import { editAgentFrame, patchFrame } from './framePatch.ts'
import { frameSnapshots } from './frameSnapshot.ts'
import { WORKER_THRESHOLD } from './frameThread.ts'
import { describeInlineData } from './inlineData.ts'
import { withLibraryAttached } from './libraryAttachment.ts'
import { store } from './store.ts'
import { noteCanvas } from './workBudget.ts'
import { WriteRefusedError } from './writeRefusal.ts'

/**
 * Writes of a frame's whole HTML and find-and-replace edits in it, prepared where they cost least. A small one is
 * prepared here, by the actions themselves (`here`). A large frame of which little changes is prepared here too, from
 * what changes (server/framePatch.ts). Anything else goes to a worker (server/frameChange/), and is worked out there
 * again when the canvas changed meanwhile.
 */

type Edited = NonNullable<JobOutput<'editFrame'>['edited']>
/** why an edit was not made: its text was not there to replace, or it adds inline data */
type Refused = Exclude<Edited, { ok: true } | { refused: string }>

interface Rewrite<Result> {
  canvasId: string
  /** left out for a frame that is not made yet */
  frame?: Frame
  change: EditInput['change']
  actor: Actor
  lane: Lane
  /** a deliberate whole-document write, which may replace a design another agent streams */
  replace?: boolean
  /** all of it on this thread, for a document small enough */
  here: () => Result
  commit: (edit: PreparedEdit) => Result
  refused: (why: Refused) => Result
  gone: () => Result
  /** throws where the write must not be made over a newer frame */
  overtaken?: () => void
}

/** The frame as saved, why it was not, or nothing where there is no such frame or canvas. */
export type SavedFrame = Frame | InlineRefusal | undefined

/** A whole document in place of a frame's. `commit` saves it, prepared or (left out) still to be. */
export function saveWithWorker(
  frame: Frame,
  command: WriteFrameCommand,
  commit: (edit?: PreparedEdit) => Frame | undefined,
  { here = commit, overtaken }: { here?: () => SavedFrame; overtaken?: () => void } = {},
): SavedFrame | Promise<SavedFrame> {
  const { patch, actor, inline, browser, replace } = command
  if (patch.html === undefined) return commit()
  return rewrite<SavedFrame>({
    canvasId: frame.canvasId,
    frame,
    change: { incoming: patch.html, inline },
    actor,
    lane: browser ? 'editor' : 'agent',
    replace,
    here,
    commit,
    refused: ({ inline: found }) => inlineRefusal(found, inline),
    gone: () => undefined,
    overtaken,
  })
}

/** A new frame with its document. */
export function createWithWorker(
  canvasId: string,
  { input, actor, inline, browser }: CreateFrameCommand,
  commit: (edit?: PreparedEdit) => Frame | undefined,
): SavedFrame | Promise<SavedFrame> {
  if (!input.html) return commit()
  return rewrite<SavedFrame>({
    canvasId,
    change: { incoming: input.html, inline },
    actor,
    lane: browser ? 'editor' : 'agent',
    here: commit,
    commit,
    refused: ({ inline: found }) => inlineRefusal(found, inline),
    gone: () => undefined,
  })
}

export function editWithWorker(
  frame: Frame,
  { frameId, actor, find, replace, inline }: EditFrameHtmlCommand,
  here: () => EditFrameHtmlResult,
): EditFrameHtmlResult | Promise<EditFrameHtmlResult> {
  return rewrite<EditFrameHtmlResult>({
    canvasId: frame.canvasId,
    frame,
    change: { find, replace },
    actor,
    lane: 'agent',
    here,
    commit(preparedEdit) {
      const written = updateFrame(frameId, {}, actor, { preparedEdit })
      return written ? { ok: true, frame: written } : { ok: false, missing: true }
    },
    refused: ({ problem, inline: found }) => (problem ? { ok: false, problem } : inlineRefusal(found, inline)),
    gone: () => ({ ok: false, missing: true }),
  })
}

function inlineRefusal(found: readonly InlineData[] | undefined, surface: Surface | undefined): InlineRefusal {
  const inline = found && describeInlineData(found, surface)
  if (!inline) throw new Error('An edit was refused without a reason')
  return { ok: false, inline }
}

function rewrite<Result>(write: Rewrite<Result>): Result | Promise<Result> {
  const { canvasId, frame, actor, change } = write
  const canvas = store.getCanvas(canvasId)
  if (!canvas || !isLarge(canvas, frame, change)) return write.here()
  noteCanvas(canvasId)
  /* also throws for a write that must wait for another agent's stream */
  const refuseUnclosed = () => refusesUnclosed(frame?.id ?? '', actor, write.replace === true)
  const patched = frame && mapAtHand(frame) && patchedEdit(canvas, frame, change, actor, refuseUnclosed())
  if (patched) return write.commit(patched)
  return changeFrames<'editFrame', Result>({
    canvasId,
    frameId: frame?.id,
    job: 'editFrame',
    lane: write.lane,
    input: (basis) => editInput(basis, change, actor.name, refuseUnclosed()),
    complete: ({ needs }, input) => needs && answered(input, needs),
    commit({ edited, prior }, { frame: current }) {
      if (!edited) throw new Error('A frame edit was committed before it was complete')
      if (!edited.ok) {
        if ('refused' in edited) throw new WriteRefusedError(edited.refused)
        return write.refused(edited)
      }
      if (current && prior !== undefined) keepWrittenHtml(current, prior)
      return write.commit(edited)
    },
    gone: write.gone,
    overtaken: write.overtaken,
  })
}

/** The write prepared from what it changes, where that is little of the frame. */
function patchedEdit(
  canvas: Canvas,
  frame: Frame,
  change: EditInput['change'],
  actor: Actor,
  refuseUnclosed: boolean,
): PreparedEdit | undefined {
  const incoming = 'find' in change ? editAgentFrame(frame, change.find, change.replace) : change.incoming
  if (incoming === undefined) return undefined
  /* whether the frame held it already takes every form of the frame to tell */
  if ('incoming' in change && change.inline && newInlineData(incoming).length) return undefined
  const patched = patchFrame(canvas, frame, repairEscapedHtml(incoming), actor.name, { refuseUnclosed })
  return patched && { saved: [], ...patched }
}

function editInput(
  { canvas, frame, defs, supplies }: Basis,
  change: EditInput['change'],
  by: string,
  refuseUnclosed: boolean,
): EditInput {
  return {
    canvasId: canvas.id,
    frameId: frame?.id ?? '',
    document: frame ? frameSnapshots()(frame) : { html: '' },
    by,
    change,
    refuseUnclosed,
    defs,
    supplies,
  }
}

type Needs = NonNullable<JobOutput<'editFrame'>['needs']>

/** The input again, with the answers to what the job asked of the rest of the canvas and its libraries. */
function answered(input: EditInput, { mains, names }: Needs): EditInput {
  const { canvasId, defs } = input
  const live = writeStoreFor(canvasId)
  const homes = new Map(defs.map(({ id, mainFrameId }) => [id, mainFrameId]))
  const asked = mains.map((id) => [id, live.frameHoldsMain(homes.get(id) ?? '', id)] as const)
  const known = { ...input, mains: new Map([...(input.mains ?? []), ...asked]) }
  return names.length ? withLibraryAttached(canvasId, known, names) : known
}

function isLarge(canvas: Canvas, frame: Frame | undefined, change: EditInput['change']): boolean {
  if (frame && loadedHtmlLength(frame) >= WORKER_THRESHOLD) return true
  const texts = 'find' in change ? [change.find, change.replace] : [change.incoming]
  return texts.some((text) => text.length >= WORKER_THRESHOLD || writtenLength(canvas, text) >= WORKER_THRESHOLD)
}

const USED = new RegExp(`<${USE_TAG}\\b[^>]*?\\scomponent\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'>]+))`, 'gi')

/** About how long a text is with its references written out: a few of them can stand for a large document. */
function writtenLength(canvas: Canvas, text: string): number {
  const lengths = new Map<string, number>()
  const lengthOf = (ref: string): number => {
    const known = lengths.get(ref)
    if (known !== undefined) return known
    /* what nests itself is rendered nowhere */
    lengths.set(ref, 0)
    const template = (findComponent(canvas.components ?? [], ref) ?? findInLibraries(canvas, ref)[0])?.template ?? ''
    const length = nestedRefs(template).reduce((sum, nested) => sum + lengthOf(nested), template.length)
    lengths.set(ref, length)
    return length
  }
  let length = text.length
  for (const [, double, single, bare] of text.matchAll(USED)) length += lengthOf(double ?? single ?? bare ?? '')
  return length
}
