import { WorkBudgetError } from '../workBudget.ts'
import { inTransaction, postCommit } from '../journal.ts'
import { dedupeIssues, prepareFrameHtml } from '../components.ts'
import { type ComponentDef, type ComponentIssue } from '../../shared/components.ts'
import { store } from '../store.ts'
import { teamOfCanvas } from '../customAgents.ts'
import { frameStatusesOf } from '../workspaces.ts'
import { withCanvasFaces } from '../canvasFaces.ts'
import { storedHtml } from '../frameCompose.ts'
import { sameAtRest } from '../frameRest.ts'
import { referencedTokens, tokensUsedBy, type DesignToken } from '../../shared/designTokens.ts'
import type { Actor } from '../../shared/types.ts'
import { DOOP_ATTR } from '../../shared/doopAttrs.ts'
import { broadcastComponent, logComponent } from './componentEvents.ts'
import { dropKey, setKey, resolveActor, broadcast } from './effects.ts'
import { createTokens } from './tokens.ts'

/** A deleted frame held a component's main: the component points at another
 *  frame carrying the marker if there is one, else at no main, so the catalog
 *  never hands out a frame that is gone. */
export function releaseMains(canvasId: string, frameId: string, actor: Actor) {
  for (const def of store.getComponents(canvasId)) {
    if (def.mainFrameId !== frameId) continue
    const marker = `${DOOP_ATTR.component}="${def.id}"`
    const elsewhere = store.getCanvas(canvasId)?.frames.find((frame) => frame.html.includes(marker))
    const released = { ...def, mainFrameId: elsewhere?.id ?? null, updatedAt: Date.now(), updatedBy: actor.name }
    store.saveComponent(canvasId, released)
    broadcastComponent(canvasId, released, actor)
  }
}

/* ------------------------------------------------------------------ */
/* Components: every frame write passes through prepareFrameHtml, and  */
/* a main that changed reaches every frame that uses it.               */
/* ------------------------------------------------------------------ */

export const componentIssues = new Map<string, ComponentIssue[]>()

/** What a stream's chunks had to say about the uses they expanded, held for its done chunk. */
export const streamIssues = new Map<string, ComponentIssue[]>()

/** What the last write to this frame had to say about its components; reading clears it. */
export function takeComponentIssues(frameId: string): ComponentIssue[] {
  const issues = componentIssues.get(frameId) ?? []
  dropKey(componentIssues, frameId)
  return issues
}

/** What the last write to this frame had to say about its components, left for whoever takes them. */
export function peekComponentIssues(frameId: string): readonly ComponentIssue[] {
  return componentIssues.get(frameId) ?? []
}

/** Something found out about a frame's last write after it landed: heard with the rest. */
export function addComponentIssue(frameId: string, issue: ComponentIssue) {
  setKey(componentIssues, frameId, [...(componentIssues.get(frameId) ?? []), issue])
}

export function prepareWrite(
  canvasId: string,
  frameId: string,
  html: string,
  priorHtml: string,
  by: string,
  { carried = [], refuseUnclosed = false }: { carried?: ComponentIssue[]; refuseUnclosed?: boolean } = {},
) {
  const canvas = store.getCanvas(canvasId)
  if (!canvas) return { html, changed: [] as ComponentDef[] }
  const prepared = prepareFrameHtml(canvas, frameId, html, by, priorHtml, { refuseUnclosed })
  const issues = dedupeIssues([...carried, ...prepared.issues])
  if (issues.length) setKey(componentIssues, frameId, issues)
  else dropKey(componentIssues, frameId)
  /* no new revision, so no propagation either: only "Go to main" needs to hear of it */
  for (const def of prepared.moved) broadcastComponent(canvasId, def, resolveActor({ name: by, kind: 'user' }))
  announceAdopted(canvasId, prepared.adopted, resolveActor({ name: by, kind: 'user' }), true)
  /* faces after the components: an expanded <doop-use> may name a library family. The
     font scan reads the composed document (a component's rules, a font token's value);
     what is stored is its source (server/frameCompose.ts) */
  return { ...prepared, html: storedHtml(canvasId, withCanvasFaces(canvasId, prepared.html)) }
}

/** Components a canvas just took up from its workspace library: the room gets
 *  the definitions, and the canvas the library's tokens they name and it lacks
 *  (an existing token of the same name is left alone). Inside a frame write the
 *  token pass waits for that write to land, since adding tokens restyles frames. */
export function announceAdopted(canvasId: string, adopted: ComponentDef[], actor: Actor, withinWrite = false) {
  if (!adopted.length) return
  for (const def of adopted) broadcastComponent(canvasId, def, actor)
  const names = adopted.map((def) => `“${def.name}”`).join(', ')
  logComponent(canvasId, actor, `added ${names} from the workspace library`)
  if (!withinWrite) return carryLibraryTokens(canvasId, adopted, actor)
  /* once the write has landed and been sent, as a write of its own: through the canvas write
     entry, which installs the carrier (`carryAdoptedTokensWith`) */
  const carry = () => carryAdopted(canvasId, adopted, actor)
  if (inTransaction()) postCommit(carry)
  else queueMicrotask(carry)
}

/* What carries the tokens of components a frame write took up, once that write has landed: the
   server's write entry installs it (`wireCanvasWrites`, server/canvasWrites.ts, called at boot),
   so that the carry runs through the entry like every other write. Unwired, the carry runs here
   as it did before the entry, and that it bypassed the entry is said, once. */
let adoptedTokenCarrier: ((canvasId: string, componentIds: string[], actor: Actor) => void) | undefined

let carryUnwiredSaid = false

function carryAdopted(canvasId: string, adopted: ComponentDef[], actor: Actor) {
  if (adoptedTokenCarrier)
    return adoptedTokenCarrier(
      canvasId,
      adopted.map((def) => def.id),
      actor,
    )
  /* unwired: carried here, as before the entry, rather than lost */
  if (!carryUnwiredSaid && libraryTokensMissing(canvasId, adopted).length) {
    carryUnwiredSaid = true
    console.error(
      '[library] carrying adopted components’ tokens outside the canvas write entry: wireCanvasWrites() was not called',
    )
  }
  carryLibraryTokens(canvasId, adopted, actor)
}

/** Carry the tokens of components a frame write took up with `carry`, once that write lands. */
export function carryAdoptedTokensWith(carry: (canvasId: string, componentIds: string[], actor: Actor) => void) {
  adoptedTokenCarrier = carry
}

/** Create the library's tokens these linked components name and the canvas
 *  lacks: on first use, and again when a pulled update starts naming new ones. */
export function carryLibraryTokens(canvasId: string, adopted: ComponentDef[], actor: Actor) {
  const missing = libraryTokensMissing(canvasId, adopted)
  if (!missing.length || !store.getCanvas(canvasId)) return []
  const inputs = aliasesLast(missing).map(({ name, type, value, themes, description }) => ({
    name,
    type,
    value,
    ...(themes ? { themes } : {}),
    ...(description ? { description } : {}),
  }))
  return createTokens(canvasId, inputs, actor) ?? []
}

/** The library's tokens these linked components name and the canvas lacks, by name. */
function libraryTokensMissing(canvasId: string, adopted: ComponentDef[]): DesignToken[] {
  const have = new Set(store.getTokens(canvasId).map((token) => token.name))
  const missing = new Map<string, DesignToken>()
  for (const def of adopted) {
    if (!def.source) continue
    const used = tokensUsedBy(`${def.template}\n${def.css}`, store.getTokens(def.source.canvasId))
    for (const token of used) if (!have.has(token.name)) missing.set(token.name, token)
  }
  return [...missing.values()]
}

/** Tokens ordered so each comes after the ones its values read: an alias is
 *  refused while what it points at does not exist yet. */
function aliasesLast(tokens: DesignToken[]): DesignToken[] {
  const placed = new Set<string>()
  const ordered: DesignToken[] = []
  const names = new Set(tokens.map((token) => token.name))
  const reads = (token: DesignToken) =>
    [token.value, ...Object.values(token.themes ?? {})].flatMap(referencedTokens).filter((name) => names.has(name))
  let waiting = tokens
  while (waiting.length) {
    const ready = waiting.filter((token) => reads(token).every((name) => placed.has(name)))
    /* a cycle cannot be ordered: hand the rest over and let each be refused on its own */
    const next = ready.length ? ready : waiting
    for (const token of next) {
      placed.add(token.name)
      ordered.push(token)
    }
    waiting = waiting.filter((token) => !placed.has(token.name))
  }
  return ordered
}

/** A canvas moved between a workspace and its owner's personal space (or got
 *  an owner): its room hears what comes with the scope, the team and the
 *  frame statuses. */
export function announceScopeChange(canvasId: string) {
  const canvas = store.getCanvas(canvasId)
  if (!canvas) return
  broadcast(canvas.id, { type: 'team', team: teamOfCanvas(canvas) })
  broadcast(canvas.id, { type: 'frame-statuses', statuses: frameStatusesOf(canvas.workspaceId) })
}

/** `sameAtRest`, false when it cannot say: the frame is then written like any other. */
export function sameAtRestOrNot(a: string, b: string, defs: readonly ComponentDef[]): boolean {
  try {
    return sameAtRest(a, b, defs)
  } catch (error) {
    if (!(error instanceof WorkBudgetError)) console.error('[frames] comparing a frame at rest failed', error)
    return false
  }
}
