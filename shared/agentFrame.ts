import { indexOfAscii } from './asciiSearch.ts'
import { attrOf, compactEdits, escapeAttr, findMarked, readInstance, type EngineContext } from './componentEngine.ts'
import { USE_TAG, isDeleted, type ComponentDef } from './components.ts'
import { DOOP_ATTR } from './doopAttrs.ts'
import { componentClosure } from './frameCompose.ts'
import type { FrameForm, FrameMap } from './frameMap.ts'

/**
 * A frame the way agents read it, from its map (shared/frameMap.ts): the text `compactDocument`
 * makes of the whole view, and what each instance is. It is the frame's source but for two
 * things: a component goes by its name, and an instance with a slot shows what the slot holds
 * when that is the component's own default. So a reference to a component with no slot in it is
 * renamed where it stands, and only the others are read from what they render.
 */
export interface AgentFrame extends FrameForm {
  instances: readonly AgentInstance[]
}

export interface AgentInstance {
  instance_id: string
  component: string
  /** its component was deleted: it keeps its look, follows nothing and takes no props */
  component_deleted?: true
  component_id: string
  props: Record<string, string>
  overridden_parts: string[]
}

/* each map's instances as agents read them. The rest of the text is the frame's own */
const kept = new WeakMap<FrameMap, { texts: string[]; instances: AgentInstance[] }>()

/** Undefined for a frame only its whole view tells about: one with a component's main, whose
 *  instances keep their place in it, or one still storing what the canvas supplies. */
export function agentFrame(map: FrameMap, ctx: EngineContext): AgentFrame | undefined {
  const { source, spans } = map
  const known = kept.get(map)
  if (known) return { ...joined(source, spans, known.texts), instances: known.instances }
  const read = readInstances(map, source, ctx)
  if (!read) return undefined
  kept.set(map, read)
  return { ...joined(source, spans, read.texts), instances: read.instances }
}

function readInstances({ view, spans, defs }: FrameMap, source: string, ctx: EngineContext) {
  if (
    [DOOP_ATTR.component, DOOP_ATTR.componentHead, DOOP_ATTR.tokens].some((attr) => indexOfAscii(source, attr) !== -1)
  )
    return undefined
  const plain = plainComponents(defs)
  const pieces: { text: string; instance?: AgentInstance }[] = spans.map((span) => {
    const reference = source.slice(span.start, span.end)
    return renamed(reference, plain) ?? { text: view.slice(span.viewStart, span.viewEnd) }
  })
  const drawn = joined(
    source,
    spans,
    pieces.map(({ text }) => text),
  )
  const edits = compactEdits(drawn.html, ctx)
  const waiting = pieces.flatMap(({ instance }, at) => (instance ? [] : [at]))
  if (edits.length !== waiting.length) return undefined
  for (const [n, at] of waiting.entries()) {
    const { start, end, el, text } = edits[n]!
    if (start !== drawn.places[at]![0] || end !== drawn.places[at]![1]) return undefined
    const instance = describeInstance(el, ctx)
    if (!instance) return undefined
    pieces[at] = { text, instance }
  }
  return { texts: pieces.map(({ text }) => text), instances: pieces.map(({ instance }) => instance!) }
}

/** What an instance is, from what it renders. */
export function describeInstance(
  el: Parameters<typeof readInstance>[0],
  ctx: EngineContext,
): AgentInstance | undefined {
  const id = attrOf(el, DOOP_ATTR.instance) ?? ''
  const def = ctx.find(id)
  const state = readInstance(el, def, ctx)
  if (!state) return undefined
  return {
    instance_id: state.instanceId,
    component: def?.name ?? id,
    ...(isDeleted(def) ? { component_deleted: true as const } : {}),
    component_id: id,
    props: state.overrides.props ?? {},
    overridden_parts: Object.keys(state.overrides.parts ?? {}),
  }
}

/** Every instance in a document, as `describeInstance` puts it. */
export function describeInstances(html: string, ctx: EngineContext): AgentInstance[] {
  return findMarked(html, DOOP_ATTR.instance).flatMap(({ el }) => describeInstance(el, ctx) ?? [])
}

/** The names of the components with no slot in them, at any depth, by id. */
function plainComponents(defs: readonly ComponentDef[]): Map<string, string> {
  const slotted = (def: ComponentDef) => def.slots.length > 0 || def.template.includes(DOOP_ATTR.slot)
  return new Map(defs.filter((def) => !componentClosure([def.id], defs).some(slotted)).map((def) => [def.id, def.name]))
}

/* a reference as `useMarkup` writes one, with props alone: any override can name a component */
const REFERENCE = new RegExp(`^<${USE_TAG} component="([^"]*)" id="([^"]*)"((?: [^\\s="]+="[^"]*")*)></${USE_TAG}>$`)

function renamed(reference: string, plain: ReadonlyMap<string, string>) {
  const [, id = '', instanceId = '', attributes = ''] = REFERENCE.exec(reference) ?? []
  const name = plain.get(id)
  if (name === undefined || attributes.includes(' overrides="')) return undefined
  const props = [...attributes.matchAll(/ ([^\s="]+)="([^"]*)"/g)].map(([, prop = '', value = '']) => [
    prop,
    unescapeAttr(value),
  ])
  return {
    text: `<${USE_TAG} component="${escapeAttr(name)}" id="${instanceId}"${attributes}></${USE_TAG}>`,
    instance: {
      instance_id: instanceId,
      component: name,
      component_id: id,
      props: Object.fromEntries(props) as Record<string, string>,
      overridden_parts: [],
    },
  }
}

/** What `escapeAttr` wrote. */
function unescapeAttr(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&')
}

/** The source with other text in its references' places, and where that stands. */
function joined(source: string, spans: FrameMap['spans'], texts: readonly string[]): FrameForm {
  const parts: string[] = []
  const places: [number, number][] = []
  let length = 0
  let cursor = 0
  for (const [at, span] of spans.entries()) {
    const gap = source.slice(cursor, span.start)
    const start = length + gap.length
    length = start + texts[at]!.length
    parts.push(gap, texts[at]!)
    places.push([start, length])
    cursor = span.end
  }
  parts.push(source.slice(cursor))
  return { html: parts.join(''), places }
}
