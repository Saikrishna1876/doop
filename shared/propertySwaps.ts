import { stableJson } from './components.ts'
import { isStoredPart, type StoredPart, type PropertyTemplate } from './propertyTemplate.ts'
import { DOOP_ATTR } from './doopAttrs.ts'

/** A visible swap leaves just {swap: id} on its owning instance. Reconstruct
 * that marker from the actual children and the template in both readers.
 * Keep ordinary text and style overrides only on independent parts.
 * The writer separately verifies the stored reference before committing. */
export function propertySwaps<T extends object>(
  instances: readonly T[],
  attr: (node: T, name: string) => string | null | undefined,
  ownerOf: (node: T) => T | null | undefined,
  templateOf: (owner: T) => PropertyTemplate,
  placed: ReadonlyMap<T, unknown>,
  scope: ReadonlySet<T>,
) {
  const swapped = new Set<T>()
  type Change = { swap: string } | StoredPart
  const markers = new Map<T, { seen: Set<string>; changes: Map<string, Change> }>()
  for (const node of instances) {
    const raw = attr(node, DOOP_ATTR.overrides)
    if (raw == null || !scope.has(node)) continue
    if (!placed.has(node) && ownerOf(node) && attr(node, DOOP_ATTR.part) == null) return
    const template = templateOf(node)
    if (!template) return
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      return
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return
    const changes = new Map<string, Change>()
    // Swaps are filled in from actual children below. Any other fields
    // will fail the exact marker comparison.
    for (const [key, value] of Object.entries(parsed)) {
      if (!isStoredPart(value)) continue
      if (!template.accepts(key, value)) return
      changes.set(key, value)
    }
    markers.set(node, { seen: new Set(), changes })
  }
  if (!markers.size) return swapped
  for (const node of instances) {
    // Independent slot references never represent swaps of template children.
    if (placed.has(node)) continue
    const owner = ownerOf(node)
    if (!owner) continue
    const marker = markers.get(owner)
    if (!marker) continue
    const part = attr(node, DOOP_ATTR.part)
    const id = attr(node, DOOP_ATTR.instance)
    if (!part || !id || marker.seen.has(part)) return
    marker.seen.add(part)
    // A style marker on the owner doesn't make its configured children swaps.
    // Only a replacement needs an editable position.
    const template = templateOf(owner)
    if (template?.children.get(part) === id) continue
    if (!template?.editable.has(part) || template.configured.has(part)) return
    marker.changes.set(part, { swap: id })
    swapped.add(node)
  }
  for (const [owner, { changes }] of markers) {
    if (!changes.size || stableJson(Object.fromEntries(changes)) !== attr(owner, DOOP_ATTR.overrides)) return
  }
  return swapped
}
