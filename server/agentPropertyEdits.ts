import { createHash } from 'node:crypto'
import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import { ComponentError } from '../shared/componentCommands.ts'
import {
  attrOf,
  kidsOf,
  parseHtml,
  parseTemplateRoot,
  templateElements,
  isElement,
  nestedInstanceId,
  partsOf,
  readInstance,
  templateValueOf,
  type Located,
} from '../shared/componentEngine.ts'
import { overrideChanges } from '../shared/overrideChanges.ts'
import { plainSlotText } from '../shared/propertySlots.ts'
import { keyed } from '../shared/schemaFields.ts'
import { fieldAssignment, partFieldKey, propertyRequest } from '../shared/componentPropertyCommand.ts'
import { observePartField } from '../shared/partFields.ts'
import { isLocalPart, isStoredPart } from '../shared/propertyTemplate.ts'
import { propertyTree } from '../shared/propertyTree.ts'
import type { PropertyOwner } from '../shared/componentRuntime.ts'
import { htmlPropertyTemplate } from '../shared/nestedProperties.ts'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'
import { isElementId } from '../shared/elementId.ts'
import {
  definitionVersions,
  MAX_NESTING_DEPTH,
  USE_TAG,
  choiceDefault,
  directBindings,
  isDeleted,
  isHollow,
  renderRevOf,
  stableJson,
} from '../shared/components.ts'
import type { Actor, Frame } from '../shared/types.ts'
import { runPropertyWrite } from './canvasWrites.ts'
import { contextFor } from './components.ts'
import { env } from './env.ts'
import { htmlLoaded } from './frameHtml.ts'
import { store } from './store.ts'

export const inspectInstances = z
  .strictObject({
    offset: z.int().nonnegative().optional(),
    reset_instance: z.literal(true).optional(),
    detach_instance: z.literal(true).optional(),
    edit_overrides: z.literal(true).optional(),
    reset_slot_owner: z.literal(true).optional(),
    swap_to: z.string().min(1).optional(),
    instance_id: z.string().optional(),
    property: z.string().min(1).optional(),
    part: z.string().min(1).optional(),
    field: partFieldKey.optional(),
    slot: z.string().min(1).optional(),
  })
  .describe(
    'List linked instances 20 at a time. Supply instance_id with a property or a plain text slot. Use part with field set to "text" or {"style":"color"} to inspect a local override, or part alone to reset it. Use swap_to with a replacement component ID for a keyed child. Use edit_overrides=true only for rich slots. Use reset_instance=true, reset_slot_owner=true or detach_instance=true to inspect the corresponding operation.',
  )

const ownerBinding = z.strictObject({
  instance_id: z.string(),
  component_id: z.string(),
  revision: z.int().nonnegative(),
  part: z.string(),
  slot_name: z.string().min(1).optional(),
})
const parentBinding = ownerBinding.extend({
  through: z
    .array(ownerBinding)
    .min(1)
    .max(MAX_NESTING_DEPTH - 2)
    .optional(),
})

function describeOwner({ instanceId, componentId, revision, part, slotName }: PropertyOwner) {
  return {
    instance_id: instanceId,
    component_id: componentId,
    revision,
    part,
    ...(slotName && { slot_name: slotName }),
  }
}

function commandOwner({ instance_id, component_id, revision, part, slot_name }: z.infer<typeof ownerBinding>) {
  return {
    instanceId: instance_id,
    componentId: component_id,
    revision,
    part,
    ...(slot_name && { slotName: slot_name }),
  }
}

const observation = z.strictObject({
  parent: parentBinding.optional(),
  canvas_id: z.string(),
  frame_id: z.string(),
  instance_id: z.string(),
  component_id: z.string(),
  revision: z.int().nonnegative(),
  version: z.int().nonnegative(),
  request_id: z.string(),
})

const binding = observation.extend({
  property: z.string(),
  assignment: z.string().nullable(),
  value: z.string().nullable(),
})

export const instanceDetach = observation
  .omit({ parent: true })
  .describe(
    'Copy the binding from inspect_instances with detach_instance=true. Detach an outer instance while keeping its contents and linked children. Send it alone.',
  )

export const overrideEdit = z
  .strictObject({
    binding: observation.omit({ parent: true }).extend({ definitions: overrideChanges.shape.definitions }),
    parts: overrideChanges.shape.parts,
  })
  .describe(
    'Copy the edit_overrides binding. Use only returned slot keys. A slot replaces all contents including placed children. A null value restores the default fill. Send alone.',
  )
export const slotOwnerReset = observation
  .omit({ parent: true })
  .describe(
    'Copy the binding from inspect_instances with reset_slot_owner=true. Clears all slot contents, placed children and other assignments on an outer instance. Send it alone.',
  )

export const instanceReset = observation
  .extend({ overrides_json: z.string() })
  .describe(
    'Copy the binding from inspect_instances with reset_instance=true. Clears assignments inside this instance, including nested edits. Keeps its placement.',
  )

export const childSwap = instanceReset
  .extend({
    parent: parentBinding,
    replacement: z.strictObject({ component_id: z.string(), revision: z.int().nonnegative() }),
  })
  .describe(
    'Copy the complete binding from inspect_instances with swap_to. Replaces a keyed child with the new component at its defaults. Check overrides_json for edits that will be removed.',
  )

export const partReset = observation
  .extend({
    part: z.string().min(1),
    override: z.strictObject({
      text: z.string().optional(),
      style: keyed(z.string().nullable()).optional(),
    }),
  })
  .describe('Copy the complete binding from inspect_instances with part. Reset just that part to the template.')

export const slotEdit = z.strictObject({
  binding: observation
    .omit({ parent: true })
    .extend({ part: z.string().min(1), slot: z.string().min(1), value: z.string() })
    .describe('Copy the complete binding from inspect_instances with slot.'),
  next: z.string().describe('Plain text. Use the template text to resume inheritance.'),
})

export const partEdit = z.strictObject({
  binding: observation
    .extend({
      part: z.string().min(1),
      field: partFieldKey,
      assignment: fieldAssignment,
      value: z.string().nullable(),
    })
    .describe('Copy the complete binding from inspect_instances with part and field.'),
  next: fieldAssignment.describe(
    'Use {"kind":"literal","value":"..."} for text or one CSS value, {"kind":"inherit"} for the template value, or {"kind":"remove"} to remove an inline template declaration.',
  ),
})

export const propertyEdit = z.strictObject({
  binding: binding.describe('Copy the complete binding from inspect_instances. Retry with the same binding and value.'),
  next: z
    .string()
    .nullable()
    .describe(
      'A label or URL (including an empty string), a declared variant or the string "true" or "false". Use null to inherit.',
    ),
})

const batchSize = 20

function ownerOf(el: Located['el']) {
  for (let node = el.parentNode; node && isElement(node); node = node.parentNode)
    if (attrOf(node, DOOP_ATTR.instance) !== undefined) return node
}

function listedPosition(el: Located['el']) {
  for (let node = el.parentNode; node && isElement(node); node = node.parentNode) {
    if (attrOf(node, DOOP_ATTR.instance) !== undefined) break
    const name = attrOf(node, DOOP_ATTR.slot)
    if (name) return { part: attrOf(node, DOOP_ATTR.part), slot_name: name }
  }
  return { part: attrOf(el, DOOP_ATTR.part) }
}

/** Inspect actual attributes, including inside inert template fragments.
 * Like the writer we reject mixed markup anywhere, but only live instances
 * belong in the agent's paginated list. Text and URLs can spell any marker. */
function inspectReferences(html: string) {
  const refs: Located[] = []
  const slots: Tree.Element[] = []
  let mixed = false
  const doc = parseHtml(html, { sourceCodeLocationInfo: true })
  const stack = kidsOf(doc).map((el) => ({ el, inert: false }))
  while (stack.length) {
    const { el, inert } = stack.pop()!
    if (attrOf(el, DOOP_ATTR.slot) !== undefined) slots.push(el)
    if (
      el.tagName === USE_TAG ||
      (attrOf(el, DOOP_ATTR.overrides) !== undefined && attrOf(el, DOOP_ATTR.instance) === undefined) ||
      attrOf(el, DOOP_ATTR.lostUse) !== undefined
    )
      mixed = true
    if (attrOf(el, DOOP_ATTR.instance) !== undefined) {
      const location = el.sourceCodeLocation
      if (inert || !location) mixed = true
      else refs.push({ el, start: location.startOffset, end: location.endOffset })
    }
    const content = 'content' in el ? (el as Tree.Template).content : undefined
    for (const child of kidsOf(content ?? el)) stack.push({ el: child, inert: inert || !!content })
  }
  return { refs: refs.sort((a, b) => a.start - b.start), slots, mixed }
}

/** Both frame readers have already authorized and loaded the frame.
 * Compact HTML hides ordinary occurrence IDs. Keep discovery separate
 * from markup and never generate a target for a missing ID. */
export function inspectFrameInstances(frame: Frame, raw: unknown) {
  const parsed = inspectInstances.safeParse(raw)
  if (!parsed.success) return { error: 'Invalid inspect_instances options.' }
  const {
    offset = 0,
    instance_id: id,
    property,
    part,
    field,
    slot,
    reset_instance,
    detach_instance,
    reset_slot_owner,
    edit_overrides,
    swap_to,
  } = parsed.data
  if (field && !part) return { error: 'Supply a part key with field.' }
  const ctx = contextFor(frame.canvasId)
  const enabled = env.DOOP_COMPACT_FRAME_STORAGE
  const { refs, slots, mixed } = inspectReferences(frame.html)
  if (
    id === undefined &&
    property === undefined &&
    part === undefined &&
    !slot &&
    !reset_instance &&
    !detach_instance &&
    !reset_slot_owner &&
    !edit_overrides &&
    !swap_to
  ) {
    return {
      instances: refs.slice(offset, offset + batchSize).map(({ el }) => {
        const component = attrOf(el, DOOP_ATTR.instance)!
        const key = attrOf(el, DOOP_ATTR.id)
        const owner = ownerOf(el)
        const ownerId = owner && attrOf(owner, DOOP_ATTR.id)
        return {
          ...(owner ? { parent_instance_id: isElementId(ownerId) ? ownerId : null, ...listedPosition(el) } : {}),
          instance_id: isElementId(key) ? key : null,
          component_id: component,
          component: ctx.find(component)?.name,
        }
      }),
      ...(offset + batchSize < refs.length ? { next_offset: offset + batchSize } : {}),
      property_edits: enabled,
    }
  }
  if (!enabled) return { error: 'Guarded property edits are disabled on this canvas.' }
  if (
    !isElementId(id) ||
    [part, slot, property, reset_instance, detach_instance, reset_slot_owner, edit_overrides, swap_to].filter(Boolean)
      .length !== 1 ||
    offset
  )
    return {
      error:
        'Supply instance_id with either property, part, slot, reset_instance=true, detach_instance=true, reset_slot_owner=true, edit_overrides=true or swap_to and omit the page offset.',
    }
  const found = refs.filter(({ el }) => attrOf(el, DOOP_ATTR.id) === id)
  if (found.length !== 1) return { error: 'Expected exactly one instance with this ID.' }
  const { el } = found[0]!
  const def = ctx.find(attrOf(el, DOOP_ATTR.instance)!)
  if (!def || isDeleted(def) || isHollow(def) || Number(attrOf(el, DOOP_ATTR.rev)) !== renderRevOf(def))
    return { error: 'The component is missing or its instance is out of date. Read the frame again.' }
  const writer = store.getCanvas(frame.canvasId)?.frameStore ?? 'server'
  for (let node = el.parentNode; node && isElement(node); node = node.parentNode)
    if (attrOf(node, DOOP_ATTR.component) !== undefined) return { error: 'Edit this placement through its main.' }
  const identity = {
    canvas_id: frame.canvasId,
    frame_id: frame.id,
    instance_id: id,
    component_id: def.id,
    revision: def.rev,
    version: frame.updatedAt,
    request_id: writer + ':' + Date.now() + ':' + nanoid(),
  }
  // The writer checks the whole reference for lossless detachment.
  // Field-edit restrictions would exclude valid assignments like attrs.
  if (edit_overrides) {
    if (ownerOf(el) || !def.slots.length) return { error: 'Choose an outer instance that owns slots.' }
    return {
      binding: { ...identity, definitions: definitionVersions(store.getComponents(frame.canvasId)) },
      slots: [...partsOf(def.template)]
        .filter(([, info]) => info.isSlot)
        .map(([part, info]) => ({ part, name: attrOf(info.el, DOOP_ATTR.slot) })),
    }
  }
  if (reset_slot_owner) {
    if (ownerOf(el) || !def.slots.length) return { error: 'Choose an outer instance that owns slots.' }
    return {
      clears: 'All assignments, slot contents and placed children will be reset to the template.',
      slots: def.slots.map(({ name }) => name),
      binding: identity satisfies z.infer<typeof slotOwnerReset>,
    }
  }
  if (detach_instance) {
    if (ownerOf(el)) return { error: 'Choose an outer instance to detach.' }
    return { binding: identity satisfies z.infer<typeof instanceDetach> }
  }
  const templates = new Map<string, ReturnType<typeof htmlPropertyTemplate>>()
  function templateOf(node: Located['el']) {
    const def = ctx.find(attrOf(node, DOOP_ATTR.instance)!)
    if (!def) return
    if (!templates.has(def.id))
      templates.set(
        def.id,
        htmlPropertyTemplate(def, (id) => ctx.find(id)),
      )
    return templates.get(def.id)
  }
  if (mixed) return { error: 'Only simple references and their keyed or slotted children support guarded edits.' }
  const resolve = propertyTree(
    refs.map(({ el }) => el),
    slots,
    attrOf,
    (node) => (node.parentNode && isElement(node.parentNode) ? node.parentNode : undefined),
  )
  const position = resolve(
    id,
    (id) => ctx.find(id),
    (def) => {
      const root = parseTemplateRoot(def.template)
      return root ? templateElements(root) : []
    },
    templateOf,
    undefined,
    (_owner, { instanceId, part }, child, inSlot) =>
      inSlot || nestedInstanceId(instanceId, part) === attrOf(child, DOOP_ATTR.id),
  )
  if (!position) return { error: 'This instance has no unambiguous editable position. Read the frame again.' }
  const { parent } = position
  if (swap_to && (!parent || parent.slotName || position.configured))
    return { error: 'Only a keyed template child can be swapped.' }
  if ((reset_instance || swap_to) && def.slots.length)
    return {
      error: 'An instance that owns slots needs a separate reset. For an outer instance inspect reset_slot_owner=true.',
    }
  const state = readInstance(el, def, ctx)
  if (!state) return { error: 'The instance is unavailable.' }
  if (state.overrides.props && position.configured) {
    for (const name of position.configured.inherited) delete state.overrides.props[name]
    if (!Object.keys(state.overrides.props).length) delete state.overrides.props
  }
  const observed = {
    ...(parent
      ? {
          parent: {
            ...describeOwner(parent),
            ...(parent.through ? { through: parent.through.map(describeOwner) } : {}),
          },
        }
      : {}),
    ...identity,
  }
  if (slot) {
    const element = slots.find((node) => attrOf(node, DOOP_ATTR.slot) === slot && ownerOf(node) === el)
    const part = element && attrOf(element, DOOP_ATTR.part)
    const template = part && partsOf(def.template).get(part)?.el
    const value = element && plainSlotText(element)
    const fallback = template ? plainSlotText(template) : undefined
    if (parent || !part || value === undefined || fallback === undefined)
      return { error: 'Choose a plain text slot on an outer instance.' }
    return { fallback, binding: { ...observed, part, slot, value } satisfies z.infer<typeof slotEdit>['binding'] }
  }
  if (swap_to && observed.parent) {
    const incoming = ctx.find(swap_to)
    if (
      !incoming ||
      incoming.id !== swap_to ||
      incoming.id === def.id ||
      incoming.slots.length ||
      isDeleted(incoming) ||
      isHollow(incoming)
    )
      return { error: 'Choose the ID of another available component without slots.' }
    return {
      binding: {
        ...observed,
        parent: observed.parent,
        overrides_json: stableJson(state.overrides),
        replacement: { component_id: incoming.id, revision: incoming.rev },
      } satisfies z.infer<typeof childSwap>,
    }
  }
  if (reset_instance) {
    return {
      binding: { ...observed, overrides_json: stableJson(state.overrides) } satisfies z.infer<typeof instanceReset>,
    }
  }
  if (!property) {
    const override = part ? state.overrides.parts?.[part] : undefined
    if (field && part) {
      const current = (!override || isStoredPart(override)) && observePartField(templateOf(el), part, field, override)
      if (!current) return { error: 'Choose unbound leaf text or an independent inline style on a keyed part.' }
      return {
        binding: {
          ...observed,
          part,
          field,
          assignment: current.expected,
          value: current.expectedValue,
        } satisfies z.infer<typeof partEdit>['binding'],
      }
    }
    if (!part || !isLocalPart(override) || !templateOf(el)?.accepts(part, override))
      return { error: 'Choose a part with an independent text or style override.' }
    return { binding: { ...observed, part, override } satisfies z.infer<typeof partReset> }
  }
  const assignment = state.overrides.props?.[property] ?? null
  const prop = def.props.find((p) => p.name === property)
  const parts = partsOf(def.template)
  const bindings = directBindings(
    def.props,
    [...parts.values()].map((p) => p.el),
    (el) => attrOf(el, DOOP_ATTR.prop),
  )
  const choice = prop && choiceDefault(prop, assignment ?? undefined)
  if (!bindings.has(property) && choice === undefined)
    return { error: 'Choose a single bound label, link, image, variant or boolean from get_component.' }
  const value =
    assignment ??
    position.configured?.defaults[property] ??
    choice ??
    prop?.default ??
    templateValueOf(property, parts) ??
    null
  return {
    ...(prop?.type === 'enum' ? { options: prop.options } : {}),
    binding: {
      ...observed,
      property,
      assignment,
      value,
    } satisfies z.infer<typeof binding>,
  }
}

const single = z.union([
  z.strictObject({ instance_id: z.string(), instance_detach: instanceDetach }),
  z.strictObject({ instance_id: z.string(), override_edit: overrideEdit }),
  z.strictObject({ instance_id: z.string(), slot_owner_reset: slotOwnerReset }),
  z.strictObject({ instance_id: z.string(), property_edit: propertyEdit }),
  z.strictObject({ instance_id: z.string(), slot_edit: slotEdit }),
  z.strictObject({ instance_id: z.string(), part_edit: partEdit }),
  z.strictObject({ instance_id: z.string(), part_reset: partReset }),
  z.strictObject({ instance_id: z.string(), instance_reset: instanceReset }),
  z.strictObject({ instance_id: z.string(), child_swap: childSwap }),
])

function agentEdit(entry: z.infer<typeof single>) {
  if ('override_edit' in entry) {
    const { binding, parts } = entry.override_edit
    return {
      binding: { ...binding, parent: undefined },
      change: { type: 'edit-component-overrides', changes: { definitions: binding.definitions, parts } },
    }
  }
  if ('slot_owner_reset' in entry)
    return { binding: { ...entry.slot_owner_reset, parent: undefined }, change: { type: 'reset-component-slot-owner' } }
  if ('instance_detach' in entry)
    return { binding: { ...entry.instance_detach, parent: undefined }, change: { type: 'detach-component-instance' } }
  if ('child_swap' in entry) {
    const binding = entry.child_swap
    const { component_id, revision } = binding.replacement
    return {
      binding,
      change: {
        type: 'swap-component-child',
        expectedInstance: binding.overrides_json,
        replacement: { componentId: component_id, revision },
      },
    }
  }
  if ('instance_reset' in entry) {
    const binding = entry.instance_reset
    return { binding, change: { type: 'reset-component-instance', expectedInstance: binding.overrides_json } }
  }
  if ('slot_edit' in entry) {
    const { binding, next } = entry.slot_edit
    return {
      binding: { ...binding, parent: undefined },
      change: {
        type: 'set-component-slot-text',
        part: binding.part,
        slotName: binding.slot,
        expectedText: binding.value,
        next,
      },
    }
  }
  if ('part_edit' in entry) {
    const { binding, next } = entry.part_edit
    return {
      binding,
      change: {
        type: 'set-component-part-field',
        part: binding.part,
        field: binding.field,
        expected: binding.assignment,
        expectedValue: binding.value,
        next,
      },
    }
  }
  if ('part_reset' in entry) {
    const binding = entry.part_reset
    return { binding, change: { type: 'reset-component-part', part: binding.part, expectedPart: binding.override } }
  }
  const { binding, next } = entry.property_edit
  return {
    binding,
    change: {
      type: 'set-component-property',
      property: binding.property,
      expected: binding.assignment === null ? { kind: 'inherit' } : { kind: 'literal', value: binding.assignment },
      expectedValue: binding.value,
      next: next === null ? { kind: 'inherit' } : { kind: 'literal', value: next },
    },
  }
}

function observedChange(entry: z.infer<typeof single>, canvasId: string, frameId: string) {
  const { binding: b, change } = agentEdit(entry)
  if (b.canvas_id !== canvasId || b.frame_id !== frameId || entry.instance_id !== b.instance_id)
    throw new ComponentError('The binding does not belong to this canvas, frame and instance.')
  return {
    requestId: b.request_id,
    baseVersion: b.version,
    change: {
      instanceId: b.instance_id,
      ...(b.parent
        ? {
            parent: {
              ...commandOwner(b.parent),
              ...(b.parent.through ? { through: b.parent.through.map(commandOwner) } : {}),
            },
          }
        : {}),
      componentId: b.component_id,
      revision: b.revision,
      ...change,
    },
  }
}

// Bind a batch retry to the same set of inspection IDs and the earliest
// expiry, separately from any single edit. Changing the order or contents
// with these IDs hits the same receipt and fails its normal digest check.
function batchCommand(frame: Frame, principal: string, observed: ReturnType<typeof observedChange>[]) {
  const { id: frameId, canvasId } = frame
  const writer = store.getCanvas(canvasId)?.frameStore ?? 'server'
  const ids = new Set<string>()
  for (const { requestId, baseVersion, change } of observed) {
    if (ids.has(requestId))
      throw new ComponentError('Use each binding only once. Send one guarded operation alone per entry.')
    ids.add(requestId)
    const request = propertyRequest(writer, canvasId, principal, {
      canvasId,
      frameId,
      requestId,
      baseVersion,
      ...change,
    })
    if (request.kind !== 'request' || request.check())
      throw new ComponentError('Guarded edit refused. Inspect each instance again before editing.')
  }
  const keys = [...ids].sort()
  const timestamp = keys[0]!.split(':')[1]
  const digest = createHash('sha256').update(JSON.stringify(keys)).digest('hex')
  return {
    type: 'edit-component-batch',
    canvasId,
    frameId,
    requestId: writer + ':' + timestamp + ':batch_' + digest,
    baseVersion: Math.max(...observed.map((item) => item.baseVersion)),
    changes: observed.map((item) => item.change),
  }
}

// The loader and dispatcher must agree even on a mixed batch: any
// guarded entry sends the whole list through strict command validation.
export function hasGuardedEdit(entries: unknown) {
  return (
    Array.isArray(entries) &&
    entries.some(
      (entry: unknown) =>
        !!entry &&
        typeof entry === 'object' &&
        ('property_edit' in entry ||
          'slot_edit' in entry ||
          'part_edit' in entry ||
          'part_reset' in entry ||
          'instance_detach' in entry ||
          'slot_owner_reset' in entry ||
          'override_edit' in entry ||
          'instance_reset' in entry ||
          'child_swap' in entry),
    )
  )
}

const guardedEntries = z.array(single).min(1).max(batchSize)

/** The binding is an observation, never authority. The owning writer resolves
 * it again and checks identity, revision, assignment and effective value. */
export async function editAgentProperty(
  canvasId: string,
  frameId: string,
  entries: unknown[],
  actor: Actor,
  principal?: string,
) {
  const parsed = guardedEntries.safeParse(entries)
  if (!parsed.success)
    throw new ComponentError(
      'Send up to 20 distinct fields with one guarded operation alone in each entry. Do not mix guarded and ordinary edits.',
    )
  if (!principal) throw new ComponentError('A guarded edit requires an authenticated account.')
  const frame = store.getFrame(frameId)
  if (frame?.canvasId !== canvasId)
    throw new ComponentError('The binding does not belong to this canvas, frame and instance.')
  if (!htmlLoaded(frame)) throw new ComponentError('Read the frame again before editing this instance.')
  if (
    parsed.data.length > 1 &&
    parsed.data.some((entry) => 'instance_detach' in entry || 'slot_owner_reset' in entry || 'override_edit' in entry)
  )
    throw new ComponentError(
      'Send instance_detach, override_edit or slot_owner_reset alone. Inspect the frame again after the change.',
    )
  const observed = parsed.data.map((entry) => observedChange(entry, canvasId, frameId))
  const first = observed[0]!
  const command =
    observed.length === 1
      ? { canvasId, frameId, requestId: first.requestId, baseVersion: first.baseVersion, ...first.change }
      : batchCommand(frame, principal, observed)
  const result = await runPropertyWrite(frame, command, actor, principal)
  if (result.kind === 'pending')
    throw new ComponentError('Save pending. Retry this exact edit with the original bindings in the same order.')
  if (result.kind !== 'committed' && result.kind !== 'repeated')
    throw new ComponentError(
      'Guarded edit refused. ' +
        ('reason' in result ? result.reason : 'The target changed.') +
        ' Inspect the instance again before editing.',
    )
  return {
    data: {
      ok: true,
      changed: result.changed,
      version: result.version,
      request_id: command.requestId,
      repeated: result.kind === 'repeated',
    },
    // After a lost response the retry may be this run's first acknowledgement.
    propertyRequestId: command.requestId,
    frames: result.changed ? [frame] : [],
  }
}
