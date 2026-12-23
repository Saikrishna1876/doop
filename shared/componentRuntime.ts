import type { ComponentProp, ComponentSlot } from './components.ts'
import type { Assignment } from './nestedProperties.ts'
import type { LocalPart } from './propertyTemplate.ts'
import type { ComposedHtml } from './frameHtml.ts'

/** Maximum independent changes in one guarded command and its undo receipt. */
export const MAX_PROPERTY_CHANGES = 20

/** A registration describes editable inputs separately from the code or template
 * that consumes them. A code handoff path on a legacy HTML component is not an
 * executable React registration. */
type Implementation =
  | { runtime: 'html'; template: string; css: string }
  | { runtime: 'react'; module: string; exportName: string; revision: string }

export interface RegisteredComponent {
  id: string
  name: string
  revision: number
  props: readonly ComponentProp[]
  slots: readonly ComponentSlot[]
  /** Variants select one of the declared enum options. */
  variants: readonly ComponentProp[]
  parts: readonly { key: string; slot?: string; component?: string }[]
  implementation: Implementation
}

/** Hosts provide a consistent snapshot. The adapter neither reads storage nor
 * commits changes. Each runtime owns its source and intermediate view types. */
export interface ComponentRuntime<Definition, Source, View, Resources> {
  inspect(definition: Definition): RegisteredComponent
  applyEdit(source: Source, resources: Resources, edit: ComponentEdit): EditResult<Source, Definition>
  resolve(source: Source, resources: Resources, where: string): View
  renderStatic(view: View, resources: Resources): ComposedHtml
}

/** Inheritance is absence. An empty literal is an authored value. */
type PropAssignment = { kind: 'inherit' } | { kind: 'literal'; value: string }

/** Each step names an owner and the part leading to the next instance. */
export interface PropertyOwner {
  instanceId: string
  componentId: string
  revision: number
  part: string
  slotName?: string
}

/** The writer supplies the source of the selected frame. The instance ID is
 * local to that frame. A swap, schema change or conflicting edit must fail. */
interface EditTarget {
  componentId: string
  revision: number
  instanceId: string
  /** Outside-in edges. Each slot selects a saved reference. Subsequent
   * keyed steps select assignments within that reference. */
  parent?: PropertyOwner & { through?: PropertyOwner[] }
}

/** A user may request a reset. Only an inverse from the writer can
 * restore the removed assignment. */
interface PartEdit extends EditTarget {
  part: string
  expectedPart: LocalPart | null
  restorePart: LocalPart | null
}

/** Compare a canonical observation. The receipt alone carries the removed
 * assignments and the revisions of components whose overrides it restores. */
export interface InstanceEdit extends EditTarget {
  /** Only a keyed swap changes the component at this position. */
  replacement?: { componentId: string; revision: number }
  expectedInstance: string
  restoreInstance: Assignment | null
  revisions?: [string, number][]
}

export interface PartFieldEdit extends EditTarget {
  part: string
  field: 'text' | { style: string }
  expected: PropAssignment | { kind: 'remove' }
  expectedValue: string | null
  next: PropAssignment | { kind: 'remove' }
}

export interface SlotTextEdit extends EditTarget {
  part: string
  slotName: string
  expectedText: string
  next: string
}

export type ComponentEdit = PropertyEdit | PartEdit | PartFieldEdit | InstanceEdit | SlotTextEdit

export interface PropertyEdit extends EditTarget {
  property: string
  /** Effective value at the start of the gesture. Null means no value. */
  expectedValue: string | null
  expected: PropAssignment
  next: PropAssignment
}

type EditResult<Source, Definition> =
  | { kind: 'patch'; source: Source; required: readonly Definition[]; inverse: ComponentEdit | null }
  | { kind: 'conflict' | 'unsupported'; reason: string }
