import type { ComponentDef } from '../../shared/components.ts'
import { repairEscapedHtml } from '../../shared/escapedHtml.ts'
import {
  frameForms,
  heldText,
  matchFrameEdit,
  withCanvasSupplies,
  type CanvasSupplies,
} from '../../shared/frameCommands.ts'
import { contextFor, prepareFrameDocument, type FrameWriteStore } from '../../shared/framePipeline.ts'
import { newInlineData, type Surface } from '../../shared/inlineData.ts'
import type { LibraryAttachment } from '../../shared/libraryCommands.ts'
import { WriteRefusedError } from '../../shared/writeRefusal.ts'
import type { FrameDocument } from '../frameSnapshot.ts'
import { inFrameSnapshot } from '../propagationRender.ts'
import { documentOf } from '../workerDocument.ts'
import { workerOperation } from '../workerOperation.ts'

/** A whole document, or a find-and-replace in the frame. `inline`: the surface an agent's document came through,
 *  which refuses inline data the frame did not hold. */
type FrameChangeText = { incoming: string; inline?: Surface } | { find: string; replace: string }

export interface EditInput {
  canvasId: string
  /** '' for a frame that is not made yet */
  frameId: string
  /** the frame before the edit */
  document: FrameDocument
  by: string
  change: FrameChangeText
  /** an agent's write is refused, not saved, when it leaves a `<doop-use>` open */
  refuseUnclosed: boolean
  defs: ComponentDef[]
  supplies: CanvasSupplies
  /** what the job asked for before (`needs`), answered */
  mains?: ReadonlyMap<string, boolean>
  library?: LibraryAttachment
}

/** Prepare a write of a frame, as `prepareWrite` (server/actions/components.ts) does over the live store. */
export function editFrame(input: EditInput) {
  const { canvasId, document, defs, supplies, mains = new Map(), library } = input
  return workerOperation('edit frame HTML', canvasId, () => {
    const html = documentOf(canvasId, document)
    const needs = { mains: new Set<string>(), names: new Set<string>() }
    const edited = inFrameSnapshot(
      { canvasId, defs, supplies },
      (snapshot, saved) => prepare(input, html, snapshot, saved),
      { mains, library, needs },
    )
    if (needs.mains.size || needs.names.size) return { needs: { mains: [...needs.mains], names: [...needs.names] } }
    if (!edited) throw new Error('A frame edit asked for something it was not sent')
    /* written out here for a frame held as its references, so the main thread need not */
    return { edited, prior: 'html' in document ? undefined : html }
  })
}

function prepare(input: EditInput, html: string, snapshot: FrameWriteStore, saved: ComponentDef[]) {
  const { frameId, by, supplies, refuseUnclosed } = input
  const matched = incomingOf(input, html, snapshot)
  if (!matched.ok) return matched
  let icons: string | undefined
  const finish = (composed: string) => {
    const finished = withCanvasSupplies(composed, supplies)
    if (finished.includes('/icons/iconify/')) icons = finished
    return finished
  }
  try {
    const incoming = repairEscapedHtml(matched.html)
    const prepared = prepareFrameDocument(snapshot, frameId, incoming, by, html, finish, { refuseUnclosed })
    return { ok: true, prepared, saved, icons } as const
  } catch (error) {
    if (error instanceof WriteRefusedError) return { ok: false, refused: error.message } as const
    throw error
  }
}

function incomingOf({ change, defs, supplies }: EditInput, html: string, snapshot: FrameWriteStore) {
  const forms = () => frameForms(html, { components: defs, ...supplies }, contextFor(snapshot))
  if ('find' in change) return matchFrameEdit(forms(), change.find, change.replace, defs)
  const { incoming, inline } = change
  /* the Doop Agent reads a frame as it is stored, others in any of its forms */
  const held = () => (inline === 'mcp' ? heldText(forms()) : html)
  const found = inline ? newInlineData(incoming, held) : []
  return found.length ? ({ ok: false, inline: found } as const) : ({ ok: true, html: incoming } as const)
}
