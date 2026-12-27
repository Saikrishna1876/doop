import { createHash } from 'node:crypto'
import { z } from 'zod'
import { attrOf, detachedMarkup, findAllMarked, kidsOf, setAttr, withDetachedCss } from './componentEngine.ts'
import type { PropertySnapshot } from './componentPropertyCommand.ts'
import { readOuter, type OuterCommand } from './outerInstance.ts'
import { DOOP_ATTR } from './doopAttrs.ts'
import type { SourceHtml } from './frameHtml.ts'
import { restingHtml } from './frameRest.ts'
import { wakingHtml } from './frameWake.ts'
import { headSlots } from './htmlSlots.ts'
import { sameStored } from './slotKeys.ts'
import { pushAll } from './pushAll.ts'

// Only a scoped writer receipt carries source to restore. A redo also
// checks the original reference so it cannot detach a newly edited copy.
export const detachedReceipt = z.strictObject({
  instanceId: z.string(),
  componentId: z.string(),
  revision: z.int().nonnegative(),
  reference: z.string(),
  restore: z
    .strictObject({
      offset: z.int().nonnegative(),
      length: z.int().nonnegative(),
      consumers: z.string(),
    })
    .nullable(),
})

type Detach = z.infer<typeof detachedReceipt>
type Target = Pick<Detach, 'componentId' | 'revision' | 'instanceId'>

const conflict = { kind: 'conflict', reason: 'The instance, its detached content, or its definition changed.' } as const
const unsupported = { kind: 'unsupported', reason: 'This instance cannot be detached losslessly.' } as const

// Detach can insert a stylesheet and font tags shared by later copies.
// Never remove an insertion while another detached element now needs it.
function consumers(source: string) {
  const keys = findAllMarked(source, DOOP_ATTR.detachedFrom).map(({ el }) => [
    attrOf(el, DOOP_ATTR.detachedFrom),
    attrOf(el, DOOP_ATTR.id),
  ])
  return createHash('sha256').update(JSON.stringify(keys)).digest('hex')
}

function replace(source: string, start: number, end: number, text: string) {
  return (source.slice(0, start) + text + source.slice(end)) as SourceHtml
}

function forward(snapshot: PropertySnapshot, target: Target, saved?: Detach) {
  const { source, components, frameId } = snapshot
  const { instanceId, componentId, revision } = target
  const checked = readOuter(snapshot, target)
  if (checked.kind !== 'outer') return checked
  const { def, ref, reference, root, required, before } = checked
  if (saved && !sameStored(saved.reference, reference)) return conflict
  const report = { lost: 0, revived: [] }
  // A slot and a keyed child's position belonged to the old owner.
  // Nested instances keep their own IDs, assignments and inner parts.
  const stack = [root.el]
  while (stack.length) {
    const node = stack.pop()!
    if (node !== root.el && attrOf(node, DOOP_ATTR.instance) !== undefined) {
      setAttr(node, DOOP_ATTR.part, null)
      continue
    }
    setAttr(node, DOOP_ATTR.slot, null)
    pushAll(stack, kidsOf(node))
  }
  const plain = detachedMarkup(root.el, def)
  const compact = restingHtml(plain, components)
  if (findAllMarked(compact, DOOP_ATTR.instance).length) return unsupported
  const body = replace(source, ref.start, ref.end, compact)
  const next = withDetachedCss(body, def) as SourceHtml
  const after = wakingHtml(next, components, frameId, report)
  if (
    report.lost ||
    report.revived.length ||
    after !== withDetachedCss(replace(before, root.start, root.end, plain), def)
  )
    return unsupported
  // withDetachedCss inserts one contiguous block, including when the
  // document has no explicit head. Record its bounds, not the frame.
  const head = headSlots(body)
  const length = next.length - body.length
  const offset = head.headClose ?? head.headOpenEnd ?? head.bodyStart ?? head.start
  if (length && (offset > ref.start || replace(next, offset, offset + length, '') !== body)) return unsupported
  const restore = { offset, length, consumers: length ? consumers(next) : '' }
  return {
    kind: 'ready',
    source: next,
    required,
    view: { before, after },
    inverse: { detach: { instanceId, componentId, revision, reference, restore } },
  } as const
}

export function prepareDetach(snapshot: PropertySnapshot, command: OuterCommand, saved?: Detach) {
  const { canvasId, frameId, requestId, baseVersion } = command
  if (
    canvasId !== snapshot.canvasId ||
    frameId !== snapshot.frameId ||
    baseVersion > snapshot.version ||
    (!saved && baseVersion !== snapshot.version)
  )
    return conflict
  const base = { canvasId, frameId, requestId, baseVersion: snapshot.version }
  if (!saved?.restore) {
    const result = forward(snapshot, command, saved)
    if (result.kind !== 'ready') return result
    return { ...base, ...result }
  }
  // Reconstruct a candidate, then replay the forward operation and
  // require exact equality with current storage. This checks the frozen
  // styles, authored children, nested assignments, and the original ID.
  const { source } = snapshot
  const { offset, length, consumers: expected } = saved.restore
  const matches = findAllMarked(source, DOOP_ATTR.id).filter(({ el }) => attrOf(el, DOOP_ATTR.id) === saved.instanceId)
  const root = matches[0]
  if (
    matches.length !== 1 ||
    !root ||
    attrOf(root.el, DOOP_ATTR.detachedFrom) !== saved.componentId + '.' + saved.revision
  )
    return conflict
  if (length && (offset + length > root.start || consumers(source) !== expected)) return conflict
  let candidate = replace(source, root.start, root.end, saved.reference)
  if (length) candidate = replace(candidate, offset, offset + length, '')
  const replay = forward({ ...snapshot, source: candidate }, saved, saved)
  if (replay.kind !== 'ready' || !sameStored(replay.source, source)) return conflict
  return {
    ...base,
    kind: 'ready',
    source: candidate,
    required: replay.required,
    view: { before: replay.view.after, after: replay.view.before },
    inverse: { detach: { ...saved, restore: null } },
  } as const
}
