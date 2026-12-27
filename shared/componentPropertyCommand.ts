import { createHash } from 'node:crypto'
import { z } from 'zod'
import { MAX_NESTING_DEPTH, isPropName, type ComponentDef } from './components.ts'
import { propertyEditSource } from './componentConversion.ts'
import { newInlineData } from './inlineData.ts'
import { isElementId } from './elementId.ts'
import { overrideChanges } from './overrideChanges.ts'
import { slotResetReceipt, prepareSlotReset } from './slotOwnerReset.ts'
import { detachedReceipt, prepareDetach } from './instanceDetach.ts'
import { savedAssignment } from './nestedProperties.ts'
import { MAX_PROPERTY_CHANGES, type ComponentEdit } from './componentRuntime.ts'
import { isLocalPart, type LocalPart } from './propertyTemplate.ts'
import type { SourceHtml } from './frameHtml.ts'
import { htmlComponentRuntime } from './htmlComponentRuntime.ts'

const text = z.string().refine((value) => !value.includes('\0') && !/[\uD800-\uDFFF]/u.test(value))
const id = z.string().min(1).max(200).pipe(text)
const assignment = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('inherit') }),
  z.strictObject({ kind: z.literal('literal'), value: text }),
])

const owner = z.strictObject({
  instanceId: id.refine(isElementId),
  componentId: id,
  revision: z.int().nonnegative(),
  part: id,
  slotName: id.optional(),
})

// A writer accepts intent only. Source, bindings, dependencies and authorization
// all come from the host. An empty literal is distinct from an explicit reset.
const command = z.strictObject({
  type: z.literal('set-component-property'),
  requestId: id,
  canvasId: id,
  frameId: id,
  baseVersion: z.int().nonnegative(),
  componentId: id,
  revision: z.int().nonnegative(),
  instanceId: id.refine(isElementId),
  parent: owner
    .extend({
      through: z
        .array(owner)
        .min(1)
        .max(MAX_NESTING_DEPTH - 2)
        .optional(),
    })
    .refine((parent) => {
      let keyed = !parent.slotName
      for (const step of parent.through ?? []) {
        if (keyed && step.slotName) return false
        if (!step.slotName) keyed = true
      }
      return true
    })
    .optional(),
  property: id.refine(isPropName),
  expected: assignment,
  expectedValue: text.nullable(),
  next: assignment,
})

const part = z.custom<LocalPart>(isLocalPart)
const target = command.omit({ property: true, expected: true, expectedValue: true, next: true })
const reset = target.extend({
  type: z.literal('reset-component-part'),
  part: id,
  expectedPart: part,
})
export const partFieldKey = z.union([z.literal('text'), z.strictObject({ style: id })])
export const fieldAssignment = z.union([...assignment.options, z.strictObject({ kind: z.literal('remove') })])
const partField = target.extend({
  type: z.literal('set-component-part-field'),
  part: id,
  field: partFieldKey,
  expected: fieldAssignment,
  expectedValue: text.nullable(),
  next: fieldAssignment,
})
const slotText = target.omit({ parent: true }).extend({
  type: z.literal('set-component-slot-text'),
  part: id,
  slotName: id,
  expectedText: text,
  next: text,
})
const resetInstance = target.extend({
  type: z.literal('reset-component-instance'),
  expectedInstance: text,
})
const replacement = z.strictObject({ componentId: id, revision: z.int().nonnegative() })
const swap = resetInstance.extend({
  type: z.literal('swap-component-child'),
  parent: target.shape.parent.unwrap(),
  replacement,
})
// A batch has one envelope, one write, and one receipt. Only the original
// forward operations are valid entries, never a batch or a receipt reversal.
const frameFields = { requestId: true, canvasId: true, frameId: true, baseVersion: true } as const
const change = z.discriminatedUnion('type', [
  command.omit(frameFields),
  reset.omit(frameFields),
  partField.omit(frameFields),
  slotText.omit(frameFields),
  resetInstance.omit(frameFields),
  swap.omit(frameFields),
])
const batch = command.pick(frameFields).extend({
  type: z.literal('edit-component-batch'),
  changes: z.array(change).min(2).max(MAX_PROPERTY_CHANGES),
})
const forward = z.discriminatedUnion('type', [command, reset, partField, slotText, resetInstance, swap, batch])

// Undo and redo both reverse a prior successful request. Only the writer
// can supply the stored assignments. The client holds opaque request IDs.
const reverse = z.strictObject({
  type: z.literal('reverse-component-property'),
  requestId: id,
  canvasId: id,
  frameId: id,
  targetRequestId: id,
})
const detach = target.omit({ parent: true }).extend({ type: z.literal('detach-component-instance') })
const resetSlotOwner = detach.extend({ type: z.literal('reset-component-slot-owner') })
const overrides = detach.extend({ type: z.literal('edit-component-overrides'), changes: overrideChanges })
const intent = z.discriminatedUnion('type', [...forward.options, reverse, detach, resetSlotOwner, overrides])
export type PropertyCommand = z.infer<typeof intent>
const envelope = { type: true, ...frameFields } as const
const undo = z.union([
  command.omit(envelope),
  partField.omit(envelope),
  slotText.omit(envelope),
  resetInstance.omit(envelope).extend({
    replacement: replacement.optional(),
    restoreInstance: savedAssignment.nullable(),
    revisions: z.array(z.tuple([z.string(), z.int().nonnegative()])),
  }),
  reset.omit(envelope).extend({ expectedPart: part.nullable(), restorePart: part.nullable() }),
])
const inverse = z.strictObject({
  scope: z.string(),
  // Keep reading single-edit receipts created before batch support.
  edit: z.union([
    undo,
    z.strictObject({ detach: detachedReceipt }),
    z.strictObject({ slotReset: slotResetReceipt }),
    z.strictObject({ changes: z.array(undo).min(2).max(MAX_PROPERTY_CHANGES) }),
  ]),
})

export interface PropertySnapshot {
  canvasId: string
  frameId: string
  version: number
  source: SourceHtml
  components: readonly ComponentDef[]
}

/** Rebase only this targeted edit. The runtime must still find one occurrence
 * with the same component, revision, assignment and effective value. Always
 * lock the newly observed version, even when the gesture began earlier. */
export function preparePropertyEdit(snapshot: PropertySnapshot, input: unknown) {
  const parsed = forward.safeParse(input)
  if (!parsed.success) return { kind: 'invalid', reason: 'Invalid property edit.' } as const
  return prepareForward(snapshot, parsed.data)
}

function prepareForward(snapshot: PropertySnapshot, input: z.infer<typeof forward>, converted = false) {
  const { canvasId, frameId, baseVersion, requestId, ...body } = input
  const edits = body.type === 'edit-component-batch' ? body.changes.map(forwardEdit) : [forwardEdit(body)]
  return prepare(snapshot, { canvasId, frameId, baseVersion, requestId }, edits, converted)
}

function forwardEdit({ type: _type, ...edit }: z.infer<typeof change>): ComponentEdit {
  if ('expectedPart' in edit) return { ...edit, restorePart: null }
  if ('expectedInstance' in edit) return { ...edit, restoreInstance: null }
  return edit
}

// An ancestor reset or swap would erase a descendant observation or
// make its meaning depend on the order in which the entries were sent.
function independent(edits: readonly ComponentEdit[]) {
  // A batch is bounded at 20. Check collisions directly instead of
  // concatenating user-provided field names into an ambiguous key.
  const prior: ComponentEdit[] = []
  const owners = new Set<string>()
  for (const edit of edits) {
    const { instanceId, parent } = edit
    for (const other of prior) {
      if (other.instanceId !== instanceId) continue
      if (
        other.componentId !== edit.componentId ||
        other.revision !== edit.revision ||
        JSON.stringify(other.parent) !== JSON.stringify(parent)
      )
        return false
      if ('expectedInstance' in edit || 'expectedInstance' in other) return false
      if ('property' in edit || 'property' in other) {
        if ('property' in edit && 'property' in other && edit.property === other.property) return false
        continue
      }
      if (edit.part !== other.part) continue
      // A part reset owns all its fields. A slot edit owns the fill.
      if (!('field' in edit) || !('field' in other)) return false
      if (JSON.stringify(edit.field) === JSON.stringify(other.field)) return false
    }
    prior.push(edit)
    if (parent) owners.add(parent.instanceId)
    for (const step of parent?.through ?? []) owners.add(step.instanceId)
  }
  return !edits.some((edit) => 'expectedInstance' in edit && owners.has(edit.instanceId))
}

function undoInReverseOrder(edits: ComponentEdit[]): ComponentEdit | { changes: ComponentEdit[] } | null {
  return edits.length > 1 ? { changes: edits.reverse() } : (edits[0] ?? null)
}

function prepare(
  snapshot: PropertySnapshot,
  {
    canvasId,
    frameId,
    baseVersion,
    requestId,
  }: Pick<z.infer<typeof command>, 'canvasId' | 'frameId' | 'baseVersion' | 'requestId'>,
  edits: readonly ComponentEdit[],
  converted: boolean,
) {
  if (canvasId !== snapshot.canvasId || frameId !== snapshot.frameId || baseVersion > snapshot.version)
    return { kind: 'conflict', reason: 'The target frame changed.' } as const

  if (edits.length > 1 && !independent(edits))
    return { kind: 'invalid', reason: 'Use distinct fields without overlapping resets or swaps.' } as const
  const resources = { components: snapshot.components, themes: [], tokens: [] }
  const references = new Map<string, { before: string; after: string }>()
  const required = new Set<ComponentDef>()
  const inverses: ComponentEdit[] = []
  // Stage in memory. Shared owners accumulate edits, but publication only
  // compares the original reference and renders the final state once.
  let source = snapshot.source
  for (const edit of edits) {
    const patch = htmlComponentRuntime.applyEdit(source, resources, edit, converted)
    if (patch.kind !== 'patch') return patch
    for (const def of patch.required) required.add(def)
    if (patch.source === source) continue
    if (!patch.inverse || !patch.reference)
      return { kind: 'unsupported', reason: 'This edit cannot be reversed.' } as const
    if (newInlineData(patch.reference.after, patch.reference.before).length)
      return { kind: 'invalid', reason: 'Use an asset URL instead of base64 data.' } as const
    const root = edit.parent?.instanceId ?? edit.instanceId
    const previous = references.get(root)
    if (previous && previous.after !== patch.reference.before)
      return { kind: 'conflict', reason: 'The containing instance changed.' } as const
    references.set(root, { before: previous?.before ?? patch.reference.before, after: patch.reference.after })
    inverses.push(patch.inverse)
    source = patch.source
  }
  return {
    kind: source === snapshot.source ? 'unchanged' : 'ready',
    requestId,
    canvasId,
    frameId,
    baseVersion: snapshot.version,
    source,
    references,
    required: [...required],
    inverse: undoInReverseOrder(inverses),
  } as const
}

export type PropertyPatch = Extract<
  ReturnType<typeof preparePropertyEdit> | ReturnType<typeof prepareDetach> | ReturnType<typeof prepareSlotReset>,
  { source: SourceHtml }
>

// Only a single changed outer placement travels with the immediate acknowledgement.
// Receipts and room events remain independent of source contents.
export type ReferenceChange = { before: string; after: string; baseVersion: number }

export function referenceChange(patch: PropertyPatch): ReferenceChange | undefined {
  if ('view' in patch || patch.references.size !== 1) return
  const change = patch.references.values().next().value
  if (!change || change.before.length + change.after.length > 8192) return
  return { before: change.before, after: change.after, baseVersion: patch.baseVersion }
}

/** An edit as its receipt keeps it, for the one that takes it back. */
export interface StoredEdit {
  inverse: string | null
  expiresAt: number
  version: number
}

interface Receipt {
  digest: string
  version: number
  changed: boolean
}

// The timestamp is part of the identity. Even after pruning, a lost reply
// cannot turn into a fresh write when someone has since restored the old value.
// A writer change requires reconciliation, including on HTTP fallback.
const windowMs = 24 * 60 * 60 * 1000
const clockSkewMs = 5 * 60 * 1000

/** After authorization, before looking at the current assignment. Hash the
 * strict schema's normalized field order, including the original base version.
 * The principal comes from authentication on either transport. */
export function propertyRequest(owner: 'actor' | 'server', canvasId: string, principal: string, input: unknown) {
  const parsed = intent.safeParse(input)
  if (!parsed.success || !principal) return { kind: 'invalid', reason: 'Invalid property edit.' } as const
  const { requestId, frameId } = parsed.data
  const parts = /^(server|actor):([1-9][0-9]{12}):[a-zA-Z0-9_-]+$/.exec(requestId)
  if (!parts) return { kind: 'invalid', reason: 'Invalid property request ID.' } as const
  if (parsed.data.canvasId !== canvasId || parts[1] !== owner)
    return { kind: 'conflict', reason: 'The canvas or writer changed.' } as const
  const issuedAt = Number(parts[2])
  const expiresAt = issuedAt + windowMs
  const digest = createHash('sha256')
    .update(JSON.stringify([principal, parsed.data]))
    .digest('hex')
  const targetRequestId = parsed.data.type === 'reverse-component-property' ? parsed.data.targetRequestId : undefined
  if (targetRequestId === requestId) return { kind: 'invalid', reason: 'Cannot reverse the same request.' } as const
  const scope = (target: string) =>
    createHash('sha256')
      .update(JSON.stringify([owner, canvasId, frameId, principal, target]))
      .digest('hex')
  return {
    kind: 'request',
    targetRequestId,
    frameId,
    requestId,
    prepare(
      stored: PropertySnapshot,
      previous?: StoredEdit,
      // Large server-owned documents are checked on a worker before taking locks.
      source = propertyEditSource(stored.frameId, stored.source, stored.components),
    ) {
      if (source === null)
        return { kind: 'unsupported', reason: 'The stored instances cannot be converted losslessly.' } as const
      const snapshot = source === stored.source ? stored : { ...stored, source }
      if (parsed.data.type === 'edit-component-overrides')
        return prepareSlotReset(snapshot, parsed.data, undefined, parsed.data.changes)
      if (parsed.data.type === 'reset-component-slot-owner') return prepareSlotReset(snapshot, parsed.data)
      if (parsed.data.type === 'detach-component-instance') return prepareDetach(snapshot, parsed.data)
      if (parsed.data.type !== 'reverse-component-property')
        return prepareForward(snapshot, parsed.data, snapshot !== stored)
      const unavailable = { kind: 'conflict', reason: 'This property edit can no longer be reversed.' } as const
      if (!previous?.inverse || previous.expiresAt <= Date.now()) return unavailable
      let restored
      try {
        restored = inverse.safeParse(JSON.parse(previous.inverse))
      } catch {
        return unavailable
      }
      if (!restored.success || restored.data.scope !== scope(parsed.data.targetRequestId)) return unavailable
      const { edit } = restored.data
      if ('slotReset' in edit)
        return prepareSlotReset(
          snapshot,
          { ...edit.slotReset, requestId, canvasId, frameId, baseVersion: previous.version },
          edit.slotReset,
        )
      if ('detach' in edit)
        return prepareDetach(
          snapshot,
          { ...edit.detach, requestId, canvasId, frameId, baseVersion: previous.version },
          edit.detach,
        )
      return prepare(
        snapshot,
        { requestId, canvasId, frameId, baseVersion: previous.version },
        'changes' in edit ? edit.changes : [edit],
        snapshot !== stored,
      )
    },
    check(receipt?: Receipt) {
      const now = Date.now()
      if (expiresAt <= now || issuedAt > now + clockSkewMs)
        return { kind: 'conflict', reason: 'Refresh the frame before retrying this edit.' } as const
      if (!receipt) return
      if (receipt.digest !== digest)
        return { kind: 'conflict', reason: 'The request ID belongs to another edit.' } as const
      return { kind: 'repeated', version: receipt.version, changed: receipt.changed } as const
    },
    receipt(patch: PropertyPatch, version: number) {
      const changed = patch.kind === 'ready'
      if (!Number.isSafeInteger(version) || (changed ? version <= patch.baseVersion : version !== patch.baseVersion))
        throw new Error('Invalid committed frame version')
      const inverse = patch.inverse && JSON.stringify({ scope: scope(requestId), edit: patch.inverse })
      return { requestId, digest, expiresAt, version, changed, inverse }
    },
  } as const
}
