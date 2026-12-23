import { serializeOuter, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { attrOf, findAllMarked, isElement, kidsOf, partsOf, slotFill } from './componentEngine.ts'
import type { SlotTextEdit } from './componentRuntime.ts'
import type { ComponentDef } from './components.ts'
import { DOOP_ATTR } from './doopAttrs.ts'
import { restingHtml } from './frameRest.ts'
import { wakingHtml } from './frameWake.ts'
import { plainSlotText, textOnly } from './propertySlots.ts'
import { sameStored } from './slotKeys.ts'

type Slot = Pick<SlotTextEdit, 'part' | 'slotName'>

/* by its key where it has one: it may have been stored under an earlier name */
function fills(el: Tree.Element, { part, slotName }: Slot) {
  const key = attrOf(el, DOOP_ATTR.slotKey)
  return key === undefined ? attrOf(el, 'slot') === slotName : key === part
}

function fillOf(owner: Tree.Element, slot: Slot) {
  return kidsOf(owner).find((el) => el.tagName === 'template' && fills(el, slot)) as Tree.Template | undefined
}

// Compare each sibling by its canonical markup, independent of the order
// in which the compactor visits slots. This includes explicit blank fills.
function siblings(owner: Tree.Element, slot: Slot) {
  return kidsOf(owner)
    .filter((el) => !fills(el, slot))
    .map((el) => serializeOuter(el))
    .sort()
}

// Reconciliation can prune fills it considers equivalent to the default.
// Both the displayed text and the assignment must survive a save and reopen.
function keepsText(
  reference: string,
  required: readonly ComponentDef[],
  edit: SlotTextEdit,
  value: string,
  inherited: boolean,
  expectedSiblings: string[],
) {
  const view = wakingHtml(reference, required, 'slot text')
  const slots = findAllMarked(view, DOOP_ATTR.slot).filter(
    ({ el }) => attrOf(el, DOOP_ATTR.part) === edit.part && attrOf(el, DOOP_ATTR.slot) === edit.slotName,
  )
  const slot = slots[0]?.el
  if (slots.length !== 1 || !slot || plainSlotText(slot) !== value) return false
  let node = slot.parentNode
  while (node && isElement(node) && attrOf(node, DOOP_ATTR.instance) === undefined) node = node.parentNode
  if (!node || !isElement(node) || attrOf(node, DOOP_ATTR.id) !== edit.instanceId) return false
  const compact = restingHtml(view, required)
  const root = findAllMarked(compact, 'component').find(({ start, end }) => start === 0 && end === compact.length)?.el
  if (!root || attrOf(root, 'id') !== edit.instanceId) return false
  const actual = siblings(root, edit)
  if (actual.length !== expectedSiblings.length || actual.some((html, i) => !sameStored(html, expectedSiblings[i]!)))
    return false
  if (wakingHtml(compact, required, 'slot text') !== view) return false
  const fill = fillOf(root, edit)
  return inherited ? !fill : !!fill && textOnly(fill.content) === value
}

/** Only the named template range changes. Other slots may contain linked
 * children and authored markup. Never reconstruct those from their view. */
export function changeSlotText(
  owner: Tree.Element,
  def: ComponentDef,
  source: string,
  required: readonly ComponentDef[],
  edit: SlotTextEdit,
) {
  const { part, slotName, expectedText, next } = edit
  const unsupported = { kind: 'unsupported', reason: 'Only lossless plain text can be edited in this slot.' } as const
  const conflict = { kind: 'conflict', reason: 'The slot or its content changed.' } as const
  const template = partsOf(def.template).get(part)
  if (
    !template?.isSlot ||
    attrOf(template.el, DOOP_ATTR.slot) !== slotName ||
    !def.slots.some((slot) => slot.name === slotName)
  )
    return conflict
  const fallback = plainSlotText(template.el)
  const fill = fillOf(owner, edit)
  const previous = fill ? textOnly(fill.content) : fallback
  const outer = owner.sourceCodeLocation
  if (
    fallback === undefined ||
    previous === undefined ||
    !outer?.endTag ||
    previous.includes('\r') ||
    /[\r\0]/.test(next)
  )
    return unsupported
  if (previous !== expectedText) return conflict
  if (previous === next) return { kind: 'change', inverse: null } as const
  const start = fill?.sourceCodeLocation?.startOffset ?? outer.endTag.startOffset
  const end = fill?.sourceCodeLocation?.endOffset ?? start
  const escaped = next
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('\u00a0', '&nbsp;')
  const text = next === fallback ? '' : slotFill(slotName, part, escaped)
  const before = source.slice(outer.startOffset, outer.endOffset)
  const after = source.slice(outer.startOffset, start) + text + source.slice(end, outer.endOffset)
  const other = siblings(owner, edit)
  if (
    !keepsText(before, required, edit, previous, !fill, other) ||
    !keepsText(after, required, edit, next, next === fallback, other)
  )
    return unsupported
  return { kind: 'change', start, end, text, inverse: { ...edit, expectedText: next, next: previous } } as const
}
