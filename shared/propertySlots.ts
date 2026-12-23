import { parseBindings, USE_TAG, type ComponentSlot, type WireComponentDef } from './components.ts'
import { DOOP_ATTR, DOOP_ATTR_PREFIX } from './doopAttrs.ts'
import { isSlotFill } from './slotKeys.ts'

// The browser and parse5 both keep a template's children in a separate fragment.
interface FillNode {
  nodeName: string
  nodeValue?: string | null
  value?: string
  childNodes?: ArrayLike<FillNode>
  content?: { childNodes: ArrayLike<FillNode> }
  attrs?: ArrayLike<{ name: string; value: string }>
  attributes?: ArrayLike<{ name: string; value: string }>
}

/** A named fill on a template child belongs to the definition. It can
 * survive a local field edit without becoming a new instance assignment.
 * Embedded references would require their own identities and dependency checks. */
export function staticTemplateFills(use: FillNode, slots: readonly ComponentSlot[] | undefined) {
  const names = new Set<string>()
  for (const child of Array.from(use.childNodes ?? [])) {
    if (child.nodeName === '#text' && !(child.nodeValue ?? child.value)?.trim()) continue
    const attrs = child.attrs ?? child.attributes
    const slot = attrs && isSlotFill(attrs) ? attrs[0] : undefined
    if (
      child.nodeName.toLowerCase() !== 'template' ||
      !child.content ||
      !slot?.value ||
      names.has(slot.value) ||
      (slots && !slots.some((s) => s.name === slot.value))
    )
      return false
    names.add(slot.value)
    const stack = Array.from(child.content.childNodes)
    while (stack.length) {
      const node = stack.pop()!
      const tag = node.nodeName.toLowerCase()
      if (
        tag === USE_TAG ||
        tag === 'template' ||
        Array.from(node.attrs ?? node.attributes ?? []).some((a) => a.name.startsWith(DOOP_ATTR_PREFIX))
      )
        return false
      if (node.childNodes) for (const item of Array.from(node.childNodes)) stack.push(item)
    }
  }
  return names.size > 0
}

interface SlotTemplate {
  rootSlotPart?: string
  parts: Map<string, string>
  fallbacks: Map<string, { slot: string; component: string }>
}

/** A direct property edit must never hide a filled slot or write a
 * binding in fallback content that the user cannot see. Both readers
 * and the writer check the same template using their native HTML tree. */
export function staticPropertySlots<T extends { tagName: string; childNodes: { length: number } }>(
  slots: readonly ComponentSlot[],
  elements: readonly T[],
  attr: (node: T, name: string) => string | null | undefined,
  parent: (node: T) => T | null | undefined,
): SlotTemplate | false {
  const names = new Set(slots.map(({ name }) => name))
  if (names.size !== slots.length) return false
  let rootSlotPart: string | undefined
  const keys = new Set<string>()
  const parts = new Map<string, string>()
  const fallbacks = new Map<string, { slot: string; component: string }>()
  for (const el of elements) {
    const key = attr(el, DOOP_ATTR.part)
    if (key && keys.has(key)) return false
    if (key) keys.add(key)
    const slot = attr(el, DOOP_ATTR.slot)
    const use = el.tagName.toLowerCase() === USE_TAG
    const bound = attr(el, DOOP_ATTR.prop) != null || attr(el, DOOP_ATTR.if) != null
    if (slot != null) {
      if (!slot || !names.delete(slot) || !key || key in Object.prototype || bound || use) return false
      parts.set(key, slot)
      if (!parent(el)) rootSlotPart = key
    } else if (!bound && !use) continue
    for (let node = parent(el); node; node = parent(node)) {
      const enclosing = attr(node, DOOP_ATTR.slot)
      if (enclosing != null) {
        // A fixed component in the default content is owned by the template.
        // Never allow a hidden binding, conditional or nested fill here.
        const component = attr(el, 'component')
        if (
          !use ||
          bound ||
          !key ||
          !component ||
          el.childNodes.length ||
          attr(el, 'overrides') != null ||
          attr(el, 'id') != null ||
          attr(el, DOOP_ATTR.id) != null
        )
          return false
        fallbacks.set(key, { slot: enclosing, component })
        break
      }
      if (
        slot != null &&
        (attr(node, DOOP_ATTR.if) != null ||
          parseBindings(attr(node, DOOP_ATTR.prop) ?? '', node.tagName.toLowerCase()).some(
            ({ target }) => target === null,
          ))
      )
        return false
    }
  }
  return names.size === 0 && { parts, fallbacks, rootSlotPart }
}

/** Slot fills leave no override marker on the rendered owner. Match all
 * slot names and part keys and locate children by their enclosing slot.
 * A component placed in a slot has its own reference in compact source. */
export function visiblePropertySlots<T extends { tagName: string; childNodes: { length: number } }>(
  instances: readonly T[],
  slots: readonly T[],
  attr: (node: T, name: string) => string | null | undefined,
  parent: (node: T) => T | null | undefined,
  definition: (id: string) => WireComponentDef | undefined,
  elements: (def: WireComponentDef) => readonly T[],
  scope: ReadonlySet<T>,
) {
  const placed = new Map<T, { part: string; slotName: string }>()
  const expected = new Map<T, Map<string, string>>()
  const templates = new Map<string, SlotTemplate>()
  for (const node of instances) {
    const id = attr(node, DOOP_ATTR.instance)
    const def = id && definition(id)
    if (!def || def.id !== id) return
    if (slots.length) {
      let fallback: { key: string; slotName: string } | undefined
      for (let ancestor = parent(node); ancestor; ancestor = parent(ancestor)) {
        const slotName = attr(ancestor, DOOP_ATTR.slot)
        if (slotName != null) {
          // An instance root loses its own template key when rendered.
          const owner = attr(ancestor, DOOP_ATTR.instance)
          const part = owner ? templates.get(owner)?.rootSlotPart : attr(ancestor, DOOP_ATTR.part)
          if (!slotName || !part) return
          const key = attr(node, DOOP_ATTR.part)
          if (key != null) fallback = { key, slotName }
          else placed.set(node, { part, slotName })
        }
        const ownerId = attr(ancestor, DOOP_ATTR.instance)
        if (ownerId != null) {
          if (fallback) {
            // Keyed defaults are not independent placements in the saved slot.
            const child = templates.get(ownerId)?.fallbacks.get(fallback.key)
            if (child?.slot !== fallback.slotName || child.component !== id || attr(node, DOOP_ATTR.overrides) != null)
              return
          }
          break
        }
      }
    }
    if (!scope.has(node) || !def.slots.length) continue
    let template = templates.get(def.id)
    if (!template) {
      const checked = staticPropertySlots(def.slots, elements(def), attr, parent)
      if (!checked) return
      template = checked
      templates.set(def.id, template)
    }
    expected.set(node, new Map(template.parts))
  }
  for (const slot of slots) {
    // Main templates share the page with placements. Their slot markers
    // have no enclosing instance and never represent a fill.
    let ancestor: T | null | undefined = slot
    while (ancestor && attr(ancestor, DOOP_ATTR.component) == null && attr(ancestor, DOOP_ATTR.instance) == null)
      ancestor = parent(ancestor)
    if (ancestor && attr(ancestor, DOOP_ATTR.component) != null) continue
    const rootSlot = attr(slot, DOOP_ATTR.instance) != null
    let owner = rootSlot ? slot : parent(slot)
    while (owner && attr(owner, DOOP_ATTR.instance) == null) {
      if (attr(owner, DOOP_ATTR.slot) != null) return
      owner = parent(owner)
    }
    if (!owner) return
    const parts = expected.get(owner)
    const key = rootSlot ? templates.get(attr(slot, DOOP_ATTR.instance)!)?.rootSlotPart : attr(slot, DOOP_ATTR.part)
    if (!parts || !key || parts.get(key) !== attr(slot, DOOP_ATTR.slot)) return
    parts.delete(key)
    if (!parts.size) expected.delete(owner)
  }
  if (!expected.size) return placed
}

interface TextContainer {
  childNodes: ArrayLike<{ nodeName: string; value?: unknown; nodeValue?: string | null }>
}

/** The exact text of a leaf slot. A text edit may never replace a child
 * element, a comment, or content in a raw-text or inert container. */
export function plainSlotText(
  el: TextContainer & {
    tagName: string
    namespaceURI: string | null
  },
) {
  if (
    el.namespaceURI !== 'http://www.w3.org/1999/xhtml' ||
    !/^(a|b|button|code|div|em|h[1-6]|i|label|li|p|small|span|strong|u)$/.test(el.tagName.toLowerCase())
  )
    return
  return textOnly(el)
}

export function textOnly(el: TextContainer) {
  if (!el.childNodes.length) return ''
  const child = el.childNodes[0]
  if (el.childNodes.length === 1 && child?.nodeName === '#text')
    return typeof child.value === 'string' ? child.value : (child.nodeValue ?? undefined)
}
