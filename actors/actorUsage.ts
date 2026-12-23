import { componentsNesting, instanceCounts, referenceNames } from '../shared/componentCommands.ts'
import { findComponent, isHollow, type ComponentDef } from '../shared/components.ts'
import { DependencyIndex } from '../shared/dependencyIndex.ts'
import type { CommittedWrite } from './actor.ts'

// Markers identify definitions. Compact references can also name a component
// or swap, so keep the spelling from storage until the command resolves it.
class StoredUses {
  private readonly markers = new DependencyIndex()
  private readonly names = new DependencyIndex()

  forget(id: string) {
    this.markers.delete(id)
    this.names.delete(id)
  }

  index(id: string, read: (id: string) => string | undefined) {
    if (this.names.dependencies(id, 'stored')) return
    const text = read(id)
    if (text === undefined) return
    const markers = instanceCounts(text)
    const names = referenceNames(text)
    this.markers.replace(id, 'stored', markers)
    this.names.replace(id, 'stored', names)
  }

  /** A null count means only rendering can establish the actual count. */
  counts(defs: readonly ComponentDef[], componentId: string, nesting: Set<string>) {
    const counts = new Map<string, number | null>()
    const hollow = isHollow(defs.find((def) => def.id === componentId))
    function add(readers: ReadonlyMap<string, number> | undefined, render: boolean) {
      if (!readers) return
      for (const [id, count] of readers) {
        const previous = counts.get(id)
        counts.set(id, render || previous === null ? null : (previous ?? 0) + count)
      }
    }
    add(this.markers.consumers(componentId), false)
    for (const parent of nesting) add(this.markers.consumers(parent), true)
    for (const ref of this.names.targets()) {
      const def = findComponent(defs, ref)
      if (def && (def.id === componentId || nesting.has(def.id)))
        add(this.names.consumers(ref), hollow || def.id !== componentId)
    }
    return counts
  }
}

/** One disposable index per awake canvas. A frame can be stored again at
 * the same timestamp. Only the committed event tells us which rows changed. */
export class ActorUsage {
  private stored = new StoredUses()
  private revision = 0

  at(revision: number) {
    if (this.revision !== revision) {
      this.stored = new StoredUses()
      this.revision = revision
    }
    return this
  }

  committed(event: Pick<CommittedWrite, 'revision' | 'frames'>) {
    if (this.revision + 1 !== event.revision) this.stored = new StoredUses()
    for (const frame of event.frames) if (frame.change !== 'updated' || frame.htmlChanged) this.stored.forget(frame.id)
    this.revision = event.revision
  }

  counts(
    ids: readonly string[],
    defs: readonly ComponentDef[],
    componentId: string,
    touched: ReadonlySet<string>,
    read: (id: string) => string | undefined,
  ) {
    // Rows already written inside a command may be rolled back, even
    // individually. Never publish their counts to the next command.
    const local = touched.size ? new StoredUses() : undefined
    for (const id of ids) (local && touched.has(id) ? local : this.stored).index(id, read)
    const nesting = componentsNesting(defs, componentId)
    const counts = this.stored.counts(defs, componentId, nesting)
    if (local) {
      for (const id of touched) counts.delete(id)
      for (const [id, count] of local.counts(defs, componentId, nesting)) counts.set(id, count)
    }
    return counts
  }
}
