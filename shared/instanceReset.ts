import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { DOOP_ATTR } from './doopAttrs.ts'
import type { InstanceEdit } from './componentRuntime.ts'
import { isPropName, stableJson, type ComponentDef } from './components.ts'
import { validParts, type Assignment, type NestedProperties } from './nestedProperties.ts'
import type { PropertyTemplate } from './propertyTemplate.ts'

/** A direct reset replaces an entire reference. Refuse to discard anything
 * other than declared assignments, including shorthand class/style attributes. */
export function directAssignment(el: Tree.Element, parts: NestedProperties) {
  const props: Record<string, string> = {}
  for (const { name, value } of el.attrs) {
    if (name === 'component' || name === 'id' || name === 'overrides' || name === DOOP_ATTR.part) continue
    if (!isPropName(name)) return
    props[name] = value
  }
  return {
    ...(Object.keys(props).length ? { props } : {}),
    ...(Object.keys(parts).length ? { parts } : {}),
  }
}

/** A reset clears the complete subtree. A swap also replaces the component
 * at the keyed position. The incoming component starts with its own defaults.
 * Only an inverse can restore assignments, under the original definition. */
export function instanceReset(
  edit: InstanceEdit,
  current: Assignment | undefined,
  byId: ReadonlyMap<string, ComponentDef>,
  templateOf: (id: string) => PropertyTemplate,
  swaps: Map<string, Set<string>>,
) {
  const { componentId, replacement, restoreInstance, expectedInstance, revisions } = edit
  const unsupported = { kind: 'unsupported', reason: 'This instance needs a more complex reset.' } as const
  const conflict = { kind: 'conflict', reason: 'The instance overrides or their definitions changed.' } as const
  if (!current || byId.get(componentId)?.slots.length) return unsupported
  const observed = stableJson(current)
  if (expectedInstance !== observed || (restoreInstance && observed !== '{}')) return conflict
  if (revisions?.some(([id, revision]) => byId.get(id)?.rev !== revision)) return conflict

  const dependencies = new Map<string, number>()
  let swap: string | undefined
  if (replacement) {
    const { parent } = edit
    if (!parent || parent.slotName || replacement.componentId === componentId) return unsupported
    const step = parent.through?.at(-1) ?? parent
    const original = templateOf(step.componentId)?.editable.get(step.part)
    if (templateOf(step.componentId)?.configured.has(step.part)) return unsupported
    const incoming = byId.get(replacement.componentId)
    if (!original || incoming?.rev !== replacement.revision) return conflict
    if (incoming.slots.length) return unsupported
    dependencies.set(incoming.id, incoming.rev)
    dependencies.set(componentId, edit.revision)
    // The template edge is already part of the dependency walk. Add the
    // new swap alongside the old one before checking cycles and depth.
    if (incoming.id !== original) {
      swap = incoming.id
      const targets = swaps.get(step.componentId) ?? new Set<string>()
      targets.add(incoming.id)
      swaps.set(step.componentId, targets)
    }
  }
  const saved = restoreInstance ?? current
  const savedId = restoreInstance && replacement ? replacement.componentId : componentId
  if (saved.parts && !validParts(savedId, saved.parts, templateOf, swaps)) return unsupported
  function check(id: string, assignment: Assignment): boolean {
    const def = byId.get(id)
    if (!def || def.slots.length) return false
    dependencies.set(id, def.rev)
    for (const [name, value] of Object.entries(assignment.props ?? {})) {
      const prop = def.props.find((item) => item.name === name)
      if (
        !prop ||
        !isPropName(name) ||
        value.includes('\0') ||
        (edit.parent?.slotName && value.includes('\r')) ||
        (prop.type === 'enum' && !prop.options?.includes(value)) ||
        (prop.type === 'boolean' && value !== 'true' && value !== 'false')
      )
        return false
    }
    for (const [part, { use, swap }] of Object.entries(assignment.parts ?? {})) {
      if (!use) continue
      const original = templateOf(id)?.editable.get(part)
      if (!original || !check(swap ?? original, use)) return false
      if (swap) {
        const replaced = byId.get(original)
        if (!replaced) return false
        dependencies.set(original, replaced.rev)
      }
    }
    return true
  }
  if (!check(savedId, saved)) return unsupported
  const next = restoreInstance ?? {}
  const inverse: InstanceEdit | null =
    !replacement && observed === stableJson(next)
      ? null
      : {
          ...edit,
          ...(replacement && {
            ...replacement,
            replacement: { componentId, revision: edit.revision },
          }),
          expectedInstance: stableJson(next),
          // writeAssignment prunes the current branch in place.
          restoreInstance: restoreInstance ? null : { ...current },
          revisions: [...dependencies],
        }
  return { kind: 'reset', inverse, next, swap } as const
}
