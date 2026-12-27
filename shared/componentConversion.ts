import type { DefaultTreeAdapterTypes as Tree } from 'parse5'
import { attrOf, contextOfDefs, expandUses, findAllMarked, parseHtml, splice, unclosedUses } from './componentEngine.ts'
import { type ComponentDef, HostFault, isDeleted, isHollow, USE_TAG } from './components.ts'
import { DOOP_ATTR as attr } from './doopAttrs.ts'
import { isElementId, newElementId, withIdStream } from './elementId.ts'
import { componentsUsedBy } from './frameCompose.ts'
import type { SourceHtml } from './frameHtml.ts'
import { restingHtml } from './frameRest.ts'
import { wakingHtml } from './frameWake.ts'
import { pushAll } from './pushAll.ts'

type Remap = { previous: string | null; next: string }
type Detachment = { instanceId: string; componentId: string }

class Repair extends Error {}

// Work in original source offsets. Only ID attributes and the markers
// of unrecoverable, fully expanded copies are spliced here. Preserve
// ordinary attributes, authored CSS, scripts, comments and whitespace.
function occurrences(doc: Tree.Document) {
  let duplicate = false
  const found: Tree.Element[] = []
  const reserved = new Set<string>()
  const stack: Tree.ChildNode[] = [...doc.childNodes]
  for (let node = stack.pop(); node; node = stack.pop()) {
    if (!('tagName' in node)) continue
    const el = node
    const use = el.tagName === USE_TAG
    const id = attrOf(el, use ? 'id' : attr.id)
    if (id !== undefined) {
      if (reserved.has(id)) duplicate = true
      reserved.add(id)
    }
    if (use || attrOf(el, attr.instance) !== undefined) found.push(el)
    if ('content' in el) {
      // A slot is part of a reference. Leave inert authored templates alone.
      if (
        attrOf(el, 'slot') !== undefined &&
        el.parentNode &&
        'tagName' in el.parentNode &&
        el.parentNode.tagName === USE_TAG
      )
        pushAll(stack, el.content.childNodes)
    } else pushAll(stack, el.childNodes)
  }
  found.sort((a, b) => (a.sourceCodeLocation?.startOffset ?? 0) - (b.sourceCodeLocation?.startOffset ?? 0))
  return { found, reserved, duplicate }
}

function repairMarkers(html: string, defs: readonly ComponentDef[]) {
  const { found, reserved } = occurrences(parseHtml(html, { sourceCodeLocationInfo: true }))
  const seen = new Set<string>()
  const remapped: Remap[] = []
  const detached: Detachment[] = []
  const edits = []
  let previousOffset = -1
  for (const el of found) {
    const location = el.sourceCodeLocation
    if (!location?.startTag || previousOffset === location.startOffset) throw new Repair('ambiguous-markup')
    previousOffset = location.startOffset
    const use = el.tagName === USE_TAG
    const key = use ? 'id' : attr.id
    const original = attrOf(el, key)
    if (original && !isElementId(original)) throw new Repair('invalid-anchor')
    let id = original
    if (!isElementId(id) || seen.has(id)) {
      do {
        id = newElementId()
      } while (reserved.has(id))
      reserved.add(id)
      const span = location.attrs?.[key]
      const position = (use && location.attrs?.component?.endOffset) || location.startOffset + 1 + el.tagName.length
      edits.push({
        start: span?.startOffset ?? position,
        end: span?.endOffset ?? position,
        text: (span ? '' : ' ') + key + '="' + id + '"',
      })
      remapped.push({ previous: original ?? null, next: id })
    }
    seen.add(id)
    if (use) continue
    const componentId = attrOf(el, attr.instance)!
    const def = defs.find((candidate) => candidate.id === componentId)
    if (def && !isDeleted(def) && !isHollow(def)) continue
    // A deleted or hollow definition can have restorable history and
    // styles. A hidden assignment can contain content absent from the DOM.
    if (def || attrOf(el, attr.props) !== undefined || attrOf(el, attr.overrides) !== undefined)
      throw new Repair('unresolved-definition')
    for (const name of [attr.instance, attr.rev]) {
      const span = location.attrs?.[name]
      if (span) edits.push({ start: span.startOffset, end: span.endOffset, text: '' })
    }
    detached.push({ instanceId: id, componentId })
  }
  return { html: splice(html, edits), remapped, detached }
}

function expand(source: string, defs: readonly ComponentDef[], frameId: string) {
  const report = { lost: 0, revived: [] as string[], leftBehind: undefined as string | undefined }
  const html = wakingHtml(source, defs, frameId, report, () => {})
  if (report.lost || report.revived.length || report.leftBehind || html.includes(attr.lostUse))
    throw new Repair('unresolved-reference')
  return html
}

/** A completely expanded document needs no marker repair or reference expansion
 * before comparison. Validate every anchor on the tree used to recover references.
 * Exact re-expansion proves the next compaction would have the same input. */
export function verifiedExpandedSource(frameId: string, html: string, defs: readonly ComponentDef[]) {
  if (html.includes(attr.lostUse) || /<doop-use\b/i.test(html)) return null
  const byId = new Map(defs.map((def) => [def.id, def]))
  if (byId.size !== defs.length) return null
  try {
    const source = restingHtml(html, defs, {
      accept(doc) {
        const { found, duplicate } = occurrences(doc)
        if (duplicate || !found.length) return false
        let offset = -1
        for (const el of found) {
          const location = el.sourceCodeLocation
          const def = byId.get(attrOf(el, attr.instance) ?? '')
          if (!location?.startTag || location.startOffset === offset || !isElementId(attrOf(el, attr.id))) return false
          if (!def || isDeleted(def) || isHollow(def)) return false
          offset = location.startOffset
        }
        return true
      },
    })
    if (source === html || !source.includes('<doop-use ')) return null
    if (source.includes(attr.instance) && findAllMarked(source, attr.instance).length) return null
    const report = { lost: 0, revived: [] }
    const view = wakingHtml(source, defs, frameId, report, () => {}, { maxExpansionChars: html.length })
    return !report.lost && !report.revived.length && view === html ? source : null
  } catch (error) {
    if (error instanceof HostFault) throw error
    return null
  }
}

/** A frame stored before compact storage, or whose conversion failed, holds rendered instances.
 * Live edits can only change the representation. Repairs belong to offline
 * maintenance, and the writer still guards the exact original row. */
export function propertyEditSource(frameId: string, source: SourceHtml, defs: readonly ComponentDef[]) {
  if (!source.includes(attr.instance)) return source
  if (!/<doop-use\b/i.test(source)) return verifiedExpandedSource(frameId, source, defs)
  const result = planComponentConversion(frameId, source, defs)
  if (result.kind === 'repair' || result.remapped.length || result.detached.length) return null
  return result.kind === 'unchanged' ? source : result.source
}

/** Side-effect free, shared by the auditor and the writers. No migration
 * on open. Never return a candidate for a partially recovered document.
 * The exact stored bytes are the backup, including noncanonical HTML. */
export function planComponentConversion(frameId: string, original: string, defs: readonly ComponentDef[]) {
  // Embedded override HTML can itself allocate IDs during expansion.
  // Isolate the whole attempt, including failures, from a caller's command.
  return withIdStream('component-conversion-v1:' + frameId, () => plan(frameId, original, defs))
}
function plan(frameId: string, original: string, defs: readonly ComponentDef[]) {
  try {
    if (!/<doop-use\b|data-doop-(?:instance|lost-use)\b/i.test(original))
      return { kind: 'unchanged', source: original, remapped: [], detached: [] } as const
    if (new Set(defs.map((def) => def.id)).size !== defs.length) throw new Repair('duplicate-definitions')
    if (original.includes(attr.lostUse)) throw new Repair('unresolved-reference')
    if (unclosedUses(original).length) throw new Repair('incomplete-reference')
    const fixed = repairMarkers(original, defs)
    const ctx = contextOfDefs(() => defs)
    ctx.lost = () => {
      throw new Repair('unresolved-reference')
    }
    const visible = expandUses(fixed.html, ctx)
    if (ctx.issues.length || visible.includes(attr.lostUse)) throw new Repair('invalid-reference')
    // Selectors in stylesheets, scripts or other components can depend
    // on the very markers an orphan would lose. Byte equality after
    // detachment alone cannot prove that styling is independent.
    if (
      fixed.detached.length &&
      (/<(?:style|script|link)\b|\s(?:on\w+|style)\s*=/i.test(visible) ||
        componentsUsedBy(visible, defs).some((def) => def.css.trim() || def.head.length))
    )
      throw new Repair('orphan-styling')
    // Never silently drop an assignment, an authored child or an anchor
    // during reconciliation. Frames needing visual decisions stay intact.
    const source = restingHtml(fixed.html, defs)
    if (findAllMarked(source, attr.instance).length) throw new Repair('noncanonical-instance')
    const reopened = expand(source, defs, frameId)
    if (visible !== reopened) throw new Repair('content-changed')
    const used = new Set<string>()
    for (const { el } of findAllMarked(reopened, attr.id)) {
      const id = attrOf(el, attr.id)!
      if (used.has(id)) throw new Repair('ambiguous-anchor')
      used.add(id)
    }
    if (restingHtml(reopened, defs) !== source || expand(source, defs, frameId) !== reopened)
      throw new Repair('unstable-round-trip')
    return {
      kind: source === original ? 'unchanged' : 'convert',
      source,
      remapped: fixed.remapped,
      detached: fixed.detached,
    } as const
  } catch (error) {
    return { kind: 'repair', reason: error instanceof Repair ? error.message : 'conversion-failed' } as const
  }
}
