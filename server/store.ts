import { nanoid } from 'nanoid'
import { canvasPages, copyPageName, framePageId, pageFrames } from '../shared/pages.ts'
import { isApproved, reopenedRecord } from '../shared/frameStatuses.ts'
import * as persist from './db/persist.ts'
import type { CanvasRole, LinkAccess } from '../shared/canvasRole.ts'
import { isCanvasElementHtml, pickPreviewFrame, preferredPreview } from '../shared/canvasPreview.ts'
import { MAX_GUIDES } from '../shared/guides.ts'
import { remapFrameTargets } from '../shared/prototype.ts'
import {
  MAX_COMPONENT_HISTORY,
  renderRevOf,
  rendersSame,
  type ComponentDef,
  type ComponentSnapshot,
} from '../shared/components.ts'
import { composeFrameHtml } from '../shared/frameCompose.ts'
import {
  THEMES_DEPENDENCY,
  bumpStyle,
  componentDependency,
  forgetStyleVersions,
  tokenDependency,
} from './styleVersion.ts'
import { byStack, frontOf, stackOf } from '../shared/frameStack.ts'
import { htmlLoaded, setHtml, setHtmlMissHandler, unloadHtml, withHtml } from './frameHtml.ts'
import { afterCommit, inTransaction, recordUndo, requireBoundary } from './journal.ts'
import { accessWrite } from './accessReads.ts'
import { needsWaking, placeheldHtml, readsKeptRevisions, wakingHtml, type WakeReport } from './frameRest.ts'
import { forgetCounts } from './componentUsage.ts'
import { runOperation } from './workBudget.ts'
import type { DesignToken } from '../shared/designTokens.ts'
import type {
  Canvas,
  CanvasGuide,
  CanvasPageInfo,
  CommunityCategory,
  Frame,
  GuidelineDoc,
  MemoryReference,
} from '../shared/types.ts'

export const MAX_PAGES = 100

/** Pages, and frames wherever they are: what a write or a drawing reads. */
type PageScope = { pages: readonly string[]; frames: readonly string[] }

/** What `store.hold` keeps in memory: the whole canvas, or a scope's pages. */
export type HoldScope = 'all' | PageScope

/** reads a load makes at most while frames keep moving onto its pages */
const MAX_LOAD_PASSES = 3

export class PageLimitError extends Error {
  constructor() {
    super(`A canvas holds at most ${MAX_PAGES} pages.`)
  }
}

export class GuideLimitError extends Error {
  constructor() {
    super(`A canvas holds at most ${MAX_GUIDES} guides.`)
  }
}

type PageCopy = {
  source: CanvasPageInfo
  page: CanvasPageInfo
  pages: CanvasPageInfo[]
  frames: Frame[]
  guides: CanvasGuide[]
}

const names = (pages: CanvasPageInfo[]) => pages.map((page) => page.name)

let scheduleHeightFit: ((frameId: string, dependency?: string) => void) | undefined

export function setHeightFitScheduler(schedule: NonNullable<typeof scheduleHeightFit>) {
  scheduleHeightFit = schedule
}

export function requestHeightFit(frame: Frame) {
  if (frame.heightMode === 'hug') afterCommit(() => scheduleHeightFit?.(frame.id))
}

/** A frame as it stands, to put back if the write about to change it is undone. Its html
 *  is read only when loaded: an unloaded frame goes back to unloaded. */
function frameState(frame: Frame) {
  const fields: Record<string, unknown> = {}
  for (const key of Object.keys(frame)) if (key !== 'html') fields[key] = (frame as never)[key]
  const loaded = htmlLoaded(frame)
  return { fields, loaded, html: loaded ? frame.html : '' }
}

function restoreFrame(frame: Frame, state: ReturnType<typeof frameState>) {
  for (const key of Object.keys(frame)) if (key !== 'html' && !(key in state.fields)) delete (frame as never)[key]
  Object.assign(frame, state.fields)
  if (state.loaded) setHtml(frame, state.html)
  else unloadHtml(frame)
}

const DONE = Promise.resolve()

/** A definition's history with the revisions read for it: the newest `MAX_COMPONENT_HISTORY`,
 *  oldest first. A row at or after the definition's own revision is from one made earlier
 *  under its id, never a past of this one. */
function joinedHistory(stored: readonly ComponentSnapshot[], def: ComponentDef): ComponentSnapshot[] {
  const byRev = new Map<number, ComponentSnapshot>()
  for (const entry of stored) if (entry.rev < def.rev) byRev.set(entry.rev, entry)
  for (const entry of def.history) byRev.set(entry.rev, entry)
  return [...byRev.values()].sort((a, b) => a.rev - b.rev).slice(-MAX_COMPONENT_HISTORY)
}

/** Something another module keeps in memory for each open canvas (`store.keepPerCanvas`). */
interface KeptPerCanvas {
  /** Undefined when the canvas's share is in memory (which counts as using it), else its read. */
  load(canvasId: string): Promise<void> | undefined
  /** Drop the share of each canvas `idle` passes: last used at `usedAt`, and not open now. */
  evict(idle: (canvasId: string, usedAt: number) => boolean): void
}

/**
 * In-memory canvas/frame state — the hot path for reads, reveals and
 * broadcasts. Every committed mutation is mirrored to the database via
 * the write-through helpers in db/persist.ts; boot hydrates from there.
 *
 * Every write here is journaled (server/journal.ts): memory changes at once,
 * with a way back recorded, and the database write waits for the commit of
 * the operation it is part of. An operation that is refused part of the way
 * leaves memory as it was and the database untouched. An undo puts back only
 * what is still its own: a frame or component someone else has written since
 * is theirs. The copies (duplicateCanvas, duplicatePage) are the exception:
 * they are durable before memory changes, and are not undone.
 *
 * Every canvas and frame is in memory except frame HTML, which is most of
 * the data: boot leaves it out and it is read per page when something needs
 * it (frameHtml.ts). Entry points (a REST route, the room join, an MCP tool,
 * an agent run, a job) await `loadPages` for the pages they work on, or
 * `load` for the whole canvas; everything past them reads the store
 * synchronously as before. `evictIdle` drops the HTML of a page nobody has
 * used for a while, never one that is held, in use or waiting on a write.
 * Components' earlier revisions are left out at boot too, and read per canvas
 * when something needs them (`loadRevisions`).
 */
/** Set a definition's `renderRev` as it is saved: where it stood when this state renders
 *  what the one it replaces did, else this revision. Decided here, the one place every
 *  save passes, since a revision is opened before its content is known (`bumpRevision`,
 *  then the main's write). The definition is the caller's own fresh object. */
function markRenderRev(def: ComponentDef, replaced: ComponentDef | undefined) {
  const carried = replaced ? (rendersSame(replaced, def) ? renderRevOf(replaced) : def.rev) : renderRevOf(def)
  if (carried < def.rev) def.renderRev = carried
  else delete def.renderRev
}

class Store {
  canvases = new Map<string, Canvas>()
  private frameIndex = new Map<string, string>() // frameId -> canvasId
  /** the page copy in flight per canvas, so the next one waits for it */
  private pageCopies = new Map<string, Promise<unknown>>()
  /** canvases with frame HTML in memory -> each page read -> when it was last used */
  private pagesUsed = new Map<string, Map<string, number>>()
  /** frames whose HTML is being read -> that read, so a second load waits for it */
  private reading = new Map<string, Promise<void>>()
  /** loads in flight per canvas: a canvas being read is never dropped meanwhile */
  private loads = new Map<string, number>()
  /** what agent runs, jobs and requests are working on, per canvas */
  private holds = new Map<string, HoldScope[]>()
  /** canvases whose components' earlier revisions are in memory (`loadRevisions`) -> when
   *  something last asked for them; and the reads in flight */
  private revisionsUsed = new Map<string, number>()
  private revisionsReading = new Map<string, Promise<void>>()
  /** what other modules keep per open canvas (`keepPerCanvas`) */
  private keptPerCanvas: KeptPerCanvas[] = []
  /** rooms, agents and streams the store cannot see (wired by index.ts): true
   *  when the whole canvas is in use, else the pages people are looking at */
  private inUse: (canvasId: string) => boolean | ReadonlySet<string> = () => false
  /** told when a page's frame HTML leaves memory (wired by index.ts: the room) */
  private pageDropped: (canvasId: string, pageId: string) => void = () => {}

  /** Put these fields of the canvas back if the transaction is undone. `deep` for the ones
   *  whose items are changed in place (tokens, guideline docs). */
  private remember(c: Canvas, keys: readonly (keyof Canvas)[], deep = false) {
    if (!inTransaction()) return
    const fields = c as unknown as Record<string, unknown>
    const before = keys.map((key) => {
      const value = fields[key]
      return { key, had: key in c, value: deep ? structuredClone(value) : Array.isArray(value) ? [...value] : value }
    })
    recordUndo(() => {
      for (const { key, had, value } of before) {
        if (had) fields[key] = value
        else delete fields[key]
      }
    })
  }

  /** The canvas row is written once per transaction, with what the canvas holds by then. */
  private saveCanvasLater(c: Canvas) {
    afterCommit(() => {
      if (this.canvases.get(c.id) !== c) return
      this.refreshPreview(c)
      persist.saveCanvas(c)
    }, `canvas:${c.id}`)
  }

  /** canvases whose preview is worked out even if that reads frames (the thumbnail changed) */
  private previewWanted = new Set<string>()

  /** Store a change of who may open the canvas before memory changes (`accessWrite`: it throws
   *  AccessNotSaved when Postgres did not take it, and nothing changes). Memory then follows the
   *  row, so it is not undone with the operation. Undefined when the canvas went meanwhile; a move
   *  into a workspace that has stopped sharing closes its link and its gallery listing too (`linkClosed`,
   *  `unlisted`). */
  private async storeAccess(
    c: Canvas,
    change: persist.CanvasAccessChange,
  ): Promise<{ linkClosed: boolean; unlisted: boolean } | undefined> {
    const written = await accessWrite(persist.writeCanvasAccess(c.id, change))
    return this.canvases.get(c.id) === c ? written : undefined
  }

  /** Memory took a stored access change: its room decides its connections again at once (the row
   *  is written whatever the rest of the operation does), and a new owner or workspace is a new
   *  team. */
  private accessChanged(c: Canvas, teamChanged: boolean) {
    this.accessListener(c.id, teamChanged)
  }

  /* Who hears that who may open a canvas changed, once the change commits: the server's room
     (server/index.ts), which decides its connections again, since each keeps the role it joined
     with. */
  private accessListener: (canvasId: string, teamChanged: boolean) => void = () => {}

  onAccessChanged(listener: (canvasId: string, teamChanged: boolean) => void) {
    this.accessListener = listener
  }

  /** A design edit landed: the canvas is as recent as it. */
  private touchCanvas(c: Canvas, at: number) {
    const before = c.updatedAt
    c.updatedAt = at
    recordUndo(() => {
      if (c.updatedAt === at) c.updatedAt = before
    })
  }

  /** The frame row is written at the commit, as the frame stands then; `now` skips the debounce. */
  private saveFrameLater(frame: Frame, now = false) {
    afterCommit(() => {
      if (this.getFrame(frame.id) === frame) persist.saveFrame(frame, now)
    }, `frame:${frame.id}`)
  }

  constructor() {
    /* a missed load still fails, but the frame's page is on its way for a retry */
    setHtmlMissHandler((canvasId, frameId) => {
      this.loadForFrames(canvasId, [frameId]).catch((error: unknown) =>
        console.error('[store] loading after a miss failed', canvasId, error),
      )
    })
  }

  // Revisit legacy automatic banners once, only when their dashboard is viewed.
  private previewsToReview = new WeakSet<Canvas>()

  init(canvases: Canvas[]) {
    for (const c of canvases) {
      c.pages = canvasPages(c)
      this.canvases.set(c.id, c)
      for (const f of c.frames) {
        /* A frame whose page is gone (the server died between a frame move
           and the page's deletion: moves persist on a debounce, pages at
           once) rejoins the first page instead of vanishing from every page. */
        if (!f.pageId || !c.pages.some((page) => page.id === f.pageId)) {
          f.pageId = c.pages[0]!.id
          if (htmlLoaded(f)) persist.saveFrame(f, true)
          else persist.saveFramePage(f.id, f.pageId)
        }
        this.frameIndex.set(f.id, c.id)
      }
      if (!c.thumbnailFrameId && c.previewFrameId) {
        const current = c.frames.find((f) => f.id === c.previewFrameId)
        if (
          current &&
          !preferredPreview(current) &&
          c.frames.some((f) => f.pageId === current.pageId && !f.hidden && !f.demo && preferredPreview(f))
        )
          this.previewsToReview.add(c)
      }
      if (c.frames.length && c.frames.every(htmlLoaded))
        this.touchPages(
          c.id,
          c.pages.map((page) => page.id),
        )
      else this.pagesUsed.delete(c.id)
    }
  }

  /** The canvas with every frame's HTML in memory (`loadPages` of every
   *  page), for work on the whole canvas. Undefined for a canvas that does
   *  not exist. */
  load(canvasId: string): Promise<Canvas | undefined> {
    return this.loadPages(canvasId, 'all')
  }

  /** The canvas with the HTML of every frame on these pages, and of
   *  `frameIds` wherever they are, in memory: read from the database the first time, shared by concurrent calls, and kept
   *  until `evictIdle` drops the page. Undefined for a canvas that does not
   *  exist. */
  async loadPages(
    canvasId: string,
    pageIds: readonly string[] | 'all',
    frameIds: readonly string[] = [],
  ): Promise<Canvas | undefined> {
    if (!this.canvases.has(canvasId)) return undefined
    this.loads.set(canvasId, (this.loads.get(canvasId) ?? 0) + 1)
    try {
      let read = false
      /* what is kept with an open canvas comes with it */
      await this.loadContent(canvasId)
      /* a frame moved onto these pages while their HTML was read is read in turn */
      for (let pass = 0; pass < MAX_LOAD_PASSES; pass++) {
        const canvas = this.canvases.get(canvasId)
        if (!canvas) return undefined
        const missing = this.framesOf(canvas, pageIds, frameIds).filter((frame) => !htmlLoaded(frame))
        if (!missing.length) break
        await this.readHtml(
          canvasId,
          missing.map((frame) => frame.id),
        )
        read = true
      }
      const canvas = this.canvases.get(canvasId)
      if (!canvas) return undefined
      this.touchPages(canvasId, this.pagesOf(canvas, pageIds, frameIds))
      /* more of the canvas is in memory now: its preview may be worked out, and
         is saved if it moved (a canvas last changed before previews were stored) */
      if ((read || this.previewWanted.has(canvasId)) && this.refreshPreview(canvas)) persist.saveCanvas(canvas)
      return canvas
    } finally {
      const left = (this.loads.get(canvasId) ?? 1) - 1
      if (left > 0) this.loads.set(canvasId, left)
      else this.loads.delete(canvasId)
    }
  }

  /** What other modules keep in memory for the canvas while it is open (`keepPerCanvas`), read
   *  the first time and shared by concurrent calls. Every entry point that can reach a canvas
   *  awaits this (or a frame load, which does) before reading the store synchronously. */
  loadContent(canvasId: string): Promise<void> {
    let reads: Promise<void>[] | undefined
    for (const kept of this.keptPerCanvas) {
      const read = kept.load(canvasId)
      if (read) (reads ??= []).push(read)
    }
    return reads ? Promise.all(reads).then(() => undefined) : DONE
  }

  /** What another module keeps in memory for each open canvas (its agent tasks:
   *  server/actions.ts) is read with the canvas (`loadContent`) and let go once the
   *  canvas is idle (`evictIdle`): no page in memory, nothing loading, holding or using it. */
  keepPerCanvas(kept: KeptPerCanvas) {
    this.keptPerCanvas.push(kept)
  }

  /**
   * The canvas's components' earlier revisions in memory (`ComponentDef.history`): read from
   * the database the first time something needs them, shared by concurrent calls, and dropped
   * again by `evictIdle` once the canvas has been left alone. Boot reads none. What needs them:
   * every write to the canvas (a write may merge a stale save against the revision an instance
   * was made from, or add a revision: `runCanvasWrite`), reading a stored frame that holds
   * instances behind their component (`readsKeptRevisions`), the history routes and tools, and
   * a copy of the canvas. Until then a definition's history holds only what was added since
   * (nothing, after a boot), and the database keeps the rest (persist.saveComponent's
   * `historyWhole`).
   */
  loadRevisions(canvasId: string): Promise<void> {
    if (this.revisionsReady(canvasId)) return DONE
    let reading = this.revisionsReading.get(canvasId)
    if (!reading) {
      reading = persist
        .readComponentRevisions(canvasId)
        .then((read) => {
          const canvas = this.canvases.get(canvasId)
          if (canvas && !this.revisionsUsed.has(canvasId)) this.takeRevisions(canvas, read)
        })
        .finally(() => this.revisionsReading.delete(canvasId))
      this.revisionsReading.set(canvasId, reading)
    }
    return reading
  }

  /** Undefined when the canvas's revisions are in memory, else their load (`loadRevisions`):
   *  for a caller that runs at once when it can (`runCanvasWrite`). */
  revisionsGate(canvasId: string): Promise<void> | undefined {
    return this.revisionsReady(canvasId) ? undefined : this.loadRevisions(canvasId)
  }

  /** Are the revisions in memory, or is there nothing to read? Counts as asking for them. */
  private revisionsReady(canvasId: string): boolean {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return true
    if (!this.revisionsUsed.has(canvasId)) {
      if (canvas.components?.length) return false
      /* no components: nothing to read */
      this.takeRevisions(canvas, new Map())
    }
    this.revisionsUsed.set(canvasId, Date.now())
    return true
  }

  /** The revisions read for a canvas, joined to what its definitions gained since (a revision
   *  added before they were read is in memory alone until its row lands). A definition's
   *  history is filled in place: it is the same definition, now with its past. */
  private takeRevisions(canvas: Canvas, read: ReadonlyMap<string, readonly ComponentSnapshot[]>) {
    for (const def of canvas.components ?? []) {
      const stored = read.get(def.id)
      if (stored?.length) def.history = joinedHistory(stored, def)
    }
    this.revisionsUsed.set(canvas.id, Date.now())
  }

  /** Drop the revisions of canvases nobody has asked for them for `idleMs`, unless the canvas
   *  has pages in memory, is being read, held or in use, or a component save of it has not
   *  landed (memory holds revisions the table does not have yet). */
  private evictRevisions(idleMs: number, now: number) {
    for (const [canvasId, usedAt] of this.revisionsUsed) {
      if (now - usedAt < idleMs || this.isBusy(canvasId) || persist.componentWritePending(canvasId)) continue
      /* the next read sets persist's note of what is filed for it afresh */
      for (const def of this.canvases.get(canvasId)?.components ?? []) def.history = []
      this.revisionsUsed.delete(canvasId)
    }
  }

  /** Is the canvas still in use: a page of it in memory, or something reading, holding or using
   *  it (a room, an agent, a stream)? What is kept with an open canvas waits until it is not. */
  isBusy(canvasId: string): boolean {
    if (this.pagesUsed.has(canvasId) || this.loads.has(canvasId) || this.holds.has(canvasId)) return true
    const inUse = this.inUse(canvasId)
    return inUse === true || (!!inUse && inUse.size > 0)
  }

  /** What a write to these frames may read: their pages, and every component
   *  main on the canvas (a write that carries a main asks whether that main
   *  lives in another frame, and a deleted one's component looks for it). */
  loadForFrames(canvasId: string, frameIds: readonly string[]): Promise<Canvas | undefined> {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return Promise.resolve(undefined)
    const { pages, frames } = this.framesScope(canvasId, frameIds)
    return this.loadPages(canvasId, pages, frames)
  }

  /** What drawing on a page may read: its frames and the component mains. */
  loadForPage(canvasId: string, pageId: string): Promise<Canvas | undefined> {
    const { pages, frames } = this.pageScope(canvasId, pageId)
    return this.loadPages(canvasId, pages, frames)
  }

  /** What a write to these frames reads (`loadForFrames`), for `hold`. */
  framesScope(canvasId: string, frameIds: readonly string[]): PageScope {
    const canvas = this.canvases.get(canvasId)
    const pages = frameIds.flatMap((id) => {
      const frame = this.getFrame(id)
      return canvas && frame && frame.canvasId === canvasId ? [framePageId(canvas, frame)] : []
    })
    return { pages, frames: [...frameIds, ...this.mainFrameIds(canvasId)] }
  }

  /** What drawing on a page reads (`loadForPage`), for `hold`. */
  pageScope(canvasId: string, pageId: string): PageScope {
    return { pages: [pageId], frames: this.mainFrameIds(canvasId) }
  }

  private mainFrameIds(canvasId: string): string[] {
    return this.getComponents(canvasId).flatMap((def) => (def.mainFrameId ? [def.mainFrameId] : []))
  }

  /** The frame with what a write to it may read in memory (`loadForFrames`);
   *  undefined when the frame is gone. */
  async loadFrame(frameId: string): Promise<Frame | undefined> {
    const canvasId = this.frameIndex.get(frameId)
    if (canvasId) await this.loadForFrames(canvasId, [frameId])
    return this.getFrame(frameId)
  }

  /** The frames a load asks for: every frame on `pageIds`, and `frameIds`. */
  private framesOf(canvas: Canvas, pageIds: readonly string[] | 'all', frameIds: readonly string[]): Frame[] {
    if (pageIds === 'all') return canvas.frames
    const pages = new Set(pageIds)
    const ids = new Set(frameIds)
    return canvas.frames.filter((frame) => ids.has(frame.id) || pages.has(framePageId(canvas, frame)))
  }

  /** The pages a load counts as used: the ones it names and the ones its frames are on. */
  private pagesOf(canvas: Canvas, pageIds: readonly string[] | 'all', frameIds: readonly string[]): string[] {
    if (pageIds === 'all') return canvasPages(canvas).map((page) => page.id)
    const pages = new Set(pageIds)
    for (const id of frameIds) {
      const frame = this.getFrame(id)
      if (frame?.canvasId === canvas.id) pages.add(framePageId(canvas, frame))
    }
    return [...pages]
  }

  private touchPages(canvasId: string, pageIds: readonly string[], at = Date.now()) {
    let used = this.pagesUsed.get(canvasId)
    if (!used) this.pagesUsed.set(canvasId, (used = new Map()))
    for (const pageId of pageIds) used.set(pageId, at)
  }

  /** Read these frames' HTML, once: a frame another load is reading already is waited for. */
  private async readHtml(canvasId: string, frameIds: readonly string[]) {
    const waits: Promise<void>[] = []
    const fresh: string[] = []
    for (const id of frameIds) {
      const pending = this.reading.get(id)
      if (pending) waits.push(pending)
      else fresh.push(id)
    }
    if (fresh.length) {
      const read = this.fetchHtml(canvasId, fresh)
      for (const id of fresh) this.reading.set(id, read)
      const done = () => {
        for (const id of fresh) if (this.reading.get(id) === read) this.reading.delete(id)
      }
      void read.then(done, done)
      waits.push(read)
    }
    await Promise.all(waits)
  }

  private async fetchHtml(canvasId: string, frameIds: readonly string[]) {
    const stored = await persist.loadFrameHtml(frameIds)
    await this.revisionsToRead(canvasId, stored.values())
    for (const id of frameIds) {
      const frame = this.getFrame(id)
      /* gone, or written while the read was in flight: that html is newer */
      if (!frame || htmlLoaded(frame)) continue
      const html = stored.get(id)
      if (html === undefined) console.error('[store] frame has no stored html', id)
      /* rendered and taken in within one turn: from here on the frame is in memory, where a
         change to a component it uses finds it (server/propagation.ts) */
      const report: WakeReport = { lost: 0, revived: [] }
      const awake = this.wakeHtml(canvasId, html ?? '', id, report)
      setHtml(frame, awake)
      /* a row stored written out and behind its components was brought up to date: stored
         again as it now is, so the next read of it has nothing to do */
      if (report.upgraded) persist.saveFrame(frame)
      const canvas = this.canvases.get(canvasId)
      if (canvas && awake !== html) forgetCounts(canvas, id)
      /* a page of frames to render is not one turn of the event loop */
      if (awake !== html) await new Promise<void>((resolve) => setImmediate(resolve))
    }
  }

  /** Load the canvas's revisions when reading any of these stored frames looks at them. */
  private async revisionsToRead(canvasId: string, stored: Iterable<string>) {
    const canvas = this.canvases.get(canvasId)
    if (!canvas || this.revisionsUsed.has(canvasId)) return
    const defs = canvas.components ?? []
    if (!defs.length) return
    for (const html of stored) if (readsKeptRevisions(html, defs)) return this.loadRevisions(canvasId)
  }

  /** Stored HTML as memory holds it: its component references written out, and instances
   *  stored written out brought up to their components (server/frameRest.ts). Each frame is
   *  an operation of its own, so a page of many frames is not one work budget. A frame that
   *  cannot be rendered (over its budget, markup the engine trips on) never fails the read
   *  of its page: its references are shown as placeholders, which the next save stores as
   *  the references again. */
  wakeHtml(canvasId: string, stored: string, frameId: string, report?: WakeReport): string {
    const canvas = this.canvases.get(canvasId)
    const defs = canvas?.components ?? []
    if (!canvas || !needsWaking(stored, defs)) return stored
    const where = `canvas ${canvasId} frame ${frameId}`
    try {
      return runOperation(`read frame ${frameId}`, canvasId, () => wakingHtml(stored, defs, where, report))
    } catch (error) {
      console.error(`[frames] ${where}: reading it failed`, error)
      try {
        return runOperation(`read frame ${frameId} as placeholders`, canvasId, () => placeheldHtml(stored, where))
      } catch (again) {
        console.error(`[frames] ${where}: placeholders failed too; read as stored`, again)
        return stored
      }
    }
  }

  /** Keep what an agent run, job or request works on in memory: the whole
   *  canvas, or the pages (and the pages of the frames) `scope` names. Call the
   *  returned function when done: those pages count as used then, and only
   *  those, so work on one page never keeps the others. Load what it needs first. */
  hold(canvasId: string, scope: HoldScope = 'all'): () => void {
    const held = this.holds.get(canvasId) ?? []
    held.push(scope)
    this.holds.set(canvasId, held)
    let released = false
    return () => {
      if (released) return
      released = true
      const left = this.holds.get(canvasId) ?? []
      const at = left.indexOf(scope)
      if (at >= 0) left.splice(at, 1)
      if (!left.length) this.holds.delete(canvasId)
      const used = this.pagesUsed.get(canvasId)
      const canvas = this.canvases.get(canvasId)
      if (!used || !canvas) return
      this.touchPages(
        canvasId,
        this.scopePages(canvas, scope).filter((pageId) => used.has(pageId)),
      )
    }
  }

  /** The pages a hold keeps. */
  private scopePages(canvas: Canvas, scope: HoldScope): string[] {
    return scope === 'all'
      ? canvasPages(canvas).map((page) => page.id)
      : this.pagesOf(canvas, scope.pages, scope.frames)
  }

  /** The pages of a canvas nothing may drop now: true for all of them (a load
   *  in flight, a hold on the whole canvas, an agent or a stream on it), else
   *  the ones held or looked at. */
  private pinnedPages(canvas: Canvas): true | Set<string> {
    if (this.loads.has(canvas.id)) return true
    const inUse = this.inUse(canvas.id)
    if (inUse === true) return true
    const pinned = new Set(inUse || [])
    for (const scope of this.holds.get(canvas.id) ?? []) {
      if (scope === 'all') return true
      for (const pageId of this.scopePages(canvas, scope)) pinned.add(pageId)
    }
    return pinned
  }

  /** Load the whole canvas, hold it for the length of `work`, release. */
  async withCanvas<T>(canvasId: string, work: (canvas: Canvas | undefined) => Promise<T>): Promise<T> {
    const canvas = await this.load(canvasId)
    const release = this.hold(canvasId, 'all')
    try {
      return await work(canvas)
    } finally {
      release()
    }
  }

  /** Load what a write to these frames may read (`loadForFrames`), hold it
   *  for the length of `work`, release. */
  async withFrames<T>(canvasId: string, frameIds: readonly string[], work: () => Promise<T>): Promise<T> {
    await this.loadForFrames(canvasId, frameIds)
    const release = this.hold(canvasId, this.framesScope(canvasId, frameIds))
    try {
      return await work()
    } finally {
      release()
    }
  }

  setInUse(check: (canvasId: string) => boolean | ReadonlySet<string>) {
    this.inUse = check
  }

  onPageDropped(listener: (canvasId: string, pageId: string) => void) {
    this.pageDropped = listener
  }

  /** Every frame of the canvas has its HTML in memory. */
  isLoaded(canvasId: string): boolean {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return false
    return canvas.frames.every(htmlLoaded)
  }

  /** Every frame on the page has its HTML in memory. */
  isPageLoaded(canvasId: string, pageId: string): boolean {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return false
    return pageFrames(canvas, pageId).every(htmlLoaded)
  }

  /** Drop the frame HTML of pages unused for `idleMs`: never one of a canvas
   *  that is held or being read, one in use (a room looking at it; an agent or
   *  a stream on the canvas) or one waiting on a frame write. Returns how many
   *  pages were dropped. */
  evictIdle(idleMs: number, now = Date.now()): number {
    let evicted = 0
    for (const canvasId of [...this.pagesUsed.keys()])
      evicted += this.evictPages(canvasId, (usedAt) => now - usedAt >= idleMs, now)
    this.evictRevisions(idleMs, now)
    for (const kept of this.keptPerCanvas)
      kept.evict((canvasId, usedAt) => now - usedAt >= idleMs && this.idleCanvas(canvasId))
    return evicted
  }

  /** Nothing has the canvas open: no page of it in memory, and nothing loading, holding or
   *  using it. */
  private idleCanvas(canvasId: string): boolean {
    if (this.pagesUsed.has(canvasId) || this.loads.has(canvasId) || this.holds.has(canvasId)) return false
    const inUse = this.inUse(canvasId)
    return !(inUse === true || (inUse && inUse.size))
  }

  /** Drop the pages of a canvas `idle` picks, unless held, in use or waiting
   *  on a frame write; returns how many were dropped. */
  private evictPages(canvasId: string, idle: (usedAt: number) => boolean, now: number): number {
    const canvas = this.canvases.get(canvasId)
    const used = this.pagesUsed.get(canvasId)
    if (!canvas || !used) {
      this.pagesUsed.delete(canvasId)
      return 0
    }
    /* frames that came into memory some other way (a frame moved onto a page,
       a component's main read with a write) count their page as used now */
    for (const frame of canvas.frames) {
      const pageId = framePageId(canvas, frame)
      if (!used.has(pageId) && htmlLoaded(frame)) used.set(pageId, now)
    }
    const pinned = this.pinnedPages(canvas)
    let dropped = 0
    for (const [pageId, usedAt] of used) {
      /* in use counts as used: the idle wait starts when the last one leaves */
      if (pinned === true || pinned.has(pageId)) {
        used.set(pageId, now)
        continue
      }
      if (!idle(usedAt) || !this.dropPage(canvas, pageId)) continue
      used.delete(pageId)
      dropped++
      this.pageDropped(canvasId, pageId)
    }
    if (!used.size) this.pagesUsed.delete(canvasId)
    return dropped
  }

  /** Unload one page's frame HTML, unless a frame on it waits on a write; true if it was dropped. */
  private dropPage(canvas: Canvas, pageId: string): boolean {
    const frames = pageFrames(canvas, pageId).filter(htmlLoaded)
    const unsaved = frames.filter((frame) => persist.frameWritePending(frame.id))
    if (unsaved.length) {
      /* idle with unsaved frames means a write failed: try it again */
      for (const frame of unsaved) persist.retryFrameWrite(frame)
      return false
    }
    for (const frame of frames) unloadHtml(frame)
    return true
  }

  /** A standalone copy of a frame with its HTML, for a render: from memory
   *  when its page is loaded, else read from the database, so one
   *  thumbnail never pulls a whole page into memory. A copy, so a page
   *  dropped while the render waits for a slot cannot take the html away. */
  async renderableFrame(frameId: string): Promise<Frame | undefined> {
    const frame = this.getFrame(frameId)
    if (!frame) return undefined
    if (htmlLoaded(frame)) return withHtml(frame, frame.html)
    const html = await persist.loadOneFrameHtml(frameId)
    await this.revisionsToRead(frame.canvasId, [html ?? ''])
    const current = this.getFrame(frameId)
    if (!current) return undefined
    if (htmlLoaded(current)) return withHtml(current, current.html)
    return withHtml(current, this.wakeHtml(current.canvasId, html ?? '', frameId))
  }

  /** The renderable copy of `frame`, for a render that was handed the
   *  frame's metadata. A frame the store no longer holds renders as given
   *  when it carries its html; otherwise this rejects. */
  async renderSource(frame: Frame): Promise<Frame> {
    const source = await this.renderableFrame(frame.id)
    if (source) return source
    if (htmlLoaded(frame)) return frame
    throw new Error(`frame ${frame.id} no longer exists`)
  }

  stats() {
    let pages = 0
    for (const used of this.pagesUsed.values()) pages += used.size
    return {
      canvases: this.canvases.size,
      loaded: this.pagesUsed.size,
      pages,
      loading: this.loads.size,
      held: this.holds.size,
      /* canvases with their components' earlier revisions in memory */
      revisions: this.revisionsUsed.size,
    }
  }

  /** The frame to preview a canvas by: the one worked out last time it was
   *  loaded and changed (none when '': nothing on it to show); before that (a
   *  canvas not loaded since previews were stored), the most recently edited frame. */
  previewFrameOf(c: Canvas): string | undefined {
    if (this.previewsToReview.delete(c) && !c.thumbnailFrameId) {
      this.previewWanted.add(c.id)
      if (this.refreshPreview(c)) persist.saveCanvas(c)
    }
    if (c.previewFrameId !== undefined)
      return c.previewFrameId && this.frameIndex.get(c.previewFrameId) === c.id ? c.previewFrameId : undefined
    return c.frames.length ? c.frames.reduce((a, b) => (b.updatedAt > a.updatedAt ? b : a)).id : undefined
  }

  /** Work the preview frame out again (shared/canvasPreview.ts). Telling a
   *  standalone shape from a frame takes its HTML: when a frame it needs is not
   *  in memory the preview stays as it is, unless the thumbnail just changed
   *  (`previewWanted`) or the stored one no longer stands (its frame hidden or gone),
   *  when those frames are read and it is worked out then.
   *  Derived state, so it is set outside the undo record; true if it moved. */
  private refreshPreview(c: Canvas): boolean {
    const pick = pickPreviewFrame(c, (frame) => (htmlLoaded(frame) ? isCanvasElementHtml(frame.html) : undefined))
    if ('unknown' in pick) {
      const stored = c.previewFrameId ? c.frames.find((frame) => frame.id === c.previewFrameId) : undefined
      const stale = !!c.previewFrameId && (!stored || !!stored.hidden)
      if (stale || this.previewWanted.has(c.id)) this.readForPreview(c.id, pick.unknown)
      return false
    }
    this.previewWanted.delete(c.id)
    /* '': worked out, nothing to show (every frame hidden or a standalone shape) */
    const next = pick.frameId ?? ''
    if (next === c.previewFrameId) return false
    c.previewFrameId = next
    return true
  }

  /** Read the frames a preview needs; the read works the preview out again and saves it. */
  private readForPreview(canvasId: string, frames: readonly Frame[]) {
    this.loadPages(
      canvasId,
      [],
      frames.map((frame) => frame.id),
    ).catch((error: unknown) => console.error('[store] could not read frames for a preview', canvasId, error))
  }

  /** "Set as thumbnail": the frame the canvas is previewed by from now on, or
   *  null for the automatic preview. The canvas must hold the frame. */
  setThumbnail(canvasId: string, frameId: string | null): Canvas | undefined {
    const c = this.canvases.get(canvasId)
    if (!c) return undefined
    if (frameId !== null && this.frameIndex.get(frameId) !== canvasId) return undefined
    requireBoundary('store.setThumbnail')
    this.remember(c, ['thumbnailFrameId'])
    if (frameId) c.thumbnailFrameId = frameId
    else delete c.thumbnailFrameId
    /* the dashboards show the new pick (or the default) at once, read if need be */
    this.previewWanted.add(canvasId)
    this.saveCanvasLater(c)
    return c
  }

  createCanvas(name: string, ownerId?: string, workspaceId?: string, folderId?: string): Canvas {
    const now = Date.now()
    const canvas: Canvas = { id: nanoid(10), name, ownerId, createdAt: now, updatedAt: now, frames: [] }
    if (workspaceId) canvas.workspaceId = workspaceId
    if (workspaceId && folderId) canvas.folderId = folderId
    requireBoundary('store.createCanvas')
    this.canvases.set(canvas.id, canvas)
    canvas.pages = canvasPages(canvas)
    this.touchPages(
      canvas.id,
      canvas.pages.map((page) => page.id),
      now,
    )
    /* new: every revision it will have is made in memory */
    this.revisionsUsed.set(canvas.id, now)
    recordUndo(() => {
      if (this.canvases.get(canvas.id) !== canvas) return
      for (const frame of canvas.frames) this.frameIndex.delete(frame.id)
      this.canvases.delete(canvas.id)
      this.pagesUsed.delete(canvas.id)
    })
    this.saveCanvasLater(canvas)
    return canvas
  }

  /** A new canvas whose row is written before it is handed out (`persist.insertCanvas`), so
   *  every canvas a request can see has a row its access is read from. What requests and agents
   *  create through; `createCanvas` alone leaves the row to the queued save. When the row is not
   *  written the canvas is taken back out and the error goes to the caller. */
  async createStoredCanvas(name: string, ownerId?: string, workspaceId?: string, folderId?: string): Promise<Canvas> {
    const canvas = this.createCanvas(name, ownerId, workspaceId, folderId)
    try {
      await accessWrite(persist.insertCanvas(canvas))
    } catch (error) {
      if (this.canvases.get(canvas.id) === canvas) {
        this.canvases.delete(canvas.id)
        this.pagesUsed.delete(canvas.id)
      }
      throw error
    }
    return canvas
  }

  /** Copy reusable design content into a new private canvas. Collaboration,
   * activity, tasks, external connections and the gallery listing belong to
   * the source only. `name` defaults to "<source> copy"; `dropDemo` leaves
   * product-made onboarding frames behind (a gallery copy is the design,
   * not the welcome tour that happened to sit next to it); `workspaceId`
   * files the copy in a workspace and `folderId` in one of its folders (the
   * caller checks the copier may file there). */
  async duplicateCanvas(
    id: string,
    ownerId: string,
    by: string,
    options: { name?: string; dropDemo?: boolean; workspaceId?: string; folderId?: string } = {},
  ): Promise<Canvas | undefined> {
    const source = await this.load(id)
    if (!source) return undefined
    /* the copy keeps the components' earlier revisions */
    await this.loadRevisions(id)
    const now = Date.now()
    const canvasId = nanoid(10)
    const sourceFrames = options.dropDemo ? source.frames.filter((frame) => !frame.demo) : source.frames
    const frameIds = new Map(sourceFrames.map((frame) => [frame.id, nanoid(10)]))
    /* the copies share one createdAt, so each keeps its place in the stack */
    const frames = sourceFrames.map((frame) => ({
      ...frame,
      id: frameIds.get(frame.id)!,
      html: remapFrameTargets(frame.html, frameIds),
      approval: null,
      z: stackOf(frame),
      canvasId,
      createdAt: now,
      updatedAt: now,
      updatedBy: by,
    }))
    const guidelines = source.guidelines?.map((doc) => ({ ...doc, updatedAt: now, updatedBy: by }))
    const tokens = source.tokens?.map((token) => ({ ...token, updatedAt: now, updatedBy: by }))
    const references = source.references?.map((ref) => ({
      ...ref,
      id: nanoid(10),
      frameId: frameIds.get(ref.frameId) ?? ref.frameId,
      pinnedBy: by,
      pinnedAt: now,
    }))
    const canvas: Canvas = {
      id: canvasId,
      name: options.name ?? `${source.name} copy`,
      ownerId,
      createdAt: now,
      updatedAt: now,
      frames,
      pages: canvasPages(source).map(({ startFrameId, ...page }) => {
        const start = startFrameId && frameIds.get(startFrameId)
        return start ? { ...page, startFrameId: start } : page
      }),
      ...(source.guides?.length ? { guides: source.guides.map((guide) => ({ ...guide })) } : {}),
      ...(options.workspaceId ? { workspaceId: options.workspaceId } : {}),
      ...(options.workspaceId && options.folderId ? { folderId: options.folderId } : {}),
      ...copiedPreview(source, frameIds),
      ...(guidelines?.length ? { guidelines } : {}),
      /* same ids: the markers in the copied frames keep pointing at them */
      ...(source.components?.length
        ? {
            components: source.components.map((def) => ({
              ...def,
              mainFrameId: def.mainFrameId ? (frameIds.get(def.mainFrameId) ?? null) : null,
              updatedAt: now,
              updatedBy: by,
            })),
          }
        : {}),
      ...(tokens?.length ? { tokens } : {}),
      ...(source.tokenThemes?.length ? { tokenThemes: [...source.tokenThemes] } : {}),
      ...(references?.length ? { references } : {}),
    }
    await persist.saveCanvasCopy(canvas)
    this.canvases.set(canvas.id, canvas)
    this.touchPages(
      canvas.id,
      canvasPages(canvas).map((page) => page.id),
    )
    /* written whole, revisions and all (persist.saveCanvasCopy) */
    this.revisionsUsed.set(canvas.id, now)
    for (const frame of frames) this.frameIndex.set(frame.id, canvas.id)
    return canvas
  }

  /** Copy a page and every frame on it (same names, geometry and html under
   * fresh ids) into a new page right after the source, named "<source> copy"
   * (numbered when that name is taken). Copies of one canvas run one after
   * another so two at once cannot pick the same name or overshoot the page
   * limit; memory changes only once the copy is durable, as with
   * duplicateCanvas. Rejects with PageLimitError when the canvas is full. */
  duplicatePage(canvasId: string, pageId: string, by: string): Promise<PageCopy | undefined> {
    const previous = this.pageCopies.get(canvasId) ?? Promise.resolve()
    const task = previous.then(
      () => this.copyPage(canvasId, pageId, by),
      () => this.copyPage(canvasId, pageId, by),
    )
    this.pageCopies.set(canvasId, task)
    const release = () => {
      if (this.pageCopies.get(canvasId) === task) this.pageCopies.delete(canvasId)
    }
    void task.then(release, release)
    return task
  }

  private async copyPage(canvasId: string, pageId: string, by: string): Promise<PageCopy | undefined> {
    const canvas = await this.loadPages(canvasId, [pageId])
    if (!canvas) return undefined
    const pages = canvasPages(canvas)
    const source = pages.find((page) => page.id === pageId)
    if (!source) return undefined
    if (pages.length >= MAX_PAGES) throw new PageLimitError()
    const now = Date.now()
    const sourceFrames = pageFrames(canvas, pageId)
    const frameIds = new Map(sourceFrames.map((frame) => [frame.id, nanoid(10)]))
    const start = source.startFrameId && frameIds.get(source.startFrameId)
    const page: CanvasPageInfo = {
      id: nanoid(10),
      name: copyPageName(source.name, names(pages)),
      ...(start ? { startFrameId: start } : {}),
      ...(source.background ? { background: source.background } : {}),
    }
    /* links within the page follow the copy; links to other pages stay */
    const frames: Frame[] = sourceFrames.map((frame) => ({
      ...frame,
      id: frameIds.get(frame.id)!,
      html: remapFrameTargets(frame.html, frameIds),
      pageId: page.id,
      approval: null,
      z: stackOf(frame),
      createdAt: now,
      updatedAt: now,
      updatedBy: by,
    }))
    const guides: CanvasGuide[] = (canvas.guides ?? [])
      .filter((guide) => guide.pageId === pageId)
      .map((guide) => ({ ...guide, id: nanoid(10), pageId: page.id }))
    /* the copy's guides count against the canvas like any other */
    if ((canvas.guides?.length ?? 0) + guides.length > MAX_GUIDES) throw new GuideLimitError()
    const next = [...pages]
    next.splice(pages.indexOf(source) + 1, 0, page)
    await persist.savePageCopy(
      { ...canvas, pages: next, guides: [...(canvas.guides ?? []), ...guides], updatedAt: now },
      frames,
    )
    if (this.canvases.get(canvasId) !== canvas) return undefined
    /* a page save may have landed during the write: slot the copy after the
       source wherever it is now (or last, if the source is gone), under a
       name the live list does not use */
    const live = canvasPages(canvas)
    if (names(live).includes(page.name)) page.name = copyPageName(source.name, names(live))
    const at = live.findIndex((candidate) => candidate.id === pageId)
    canvas.pages = [...live]
    canvas.pages.splice(at === -1 ? live.length : at + 1, 0, page)
    canvas.frames.push(...frames)
    canvas.frames.sort(byStack)
    for (const frame of frames) this.frameIndex.set(frame.id, canvasId)
    /* guides placed while the copy was being written stay alongside; the
       copy keeps only as many of its own as the limit still has room for */
    const room = Math.max(0, MAX_GUIDES - (canvas.guides?.length ?? 0))
    if (guides.length > room) guides.splice(room)
    if (guides.length) canvas.guides = [...(canvas.guides ?? []), ...guides]
    canvas.updatedAt = Math.max(canvas.updatedAt, now)
    /* always: a canvas save made during the copy was queued with the page list before it, and
       lands after the copy's own write (persist's row order) */
    persist.saveCanvas(canvas)
    return { source, page, pages: canvas.pages, frames, guides }
  }

  /** Replace the page list. Returns the saved pages (flow starts kept) and
   *  the guides that went with deleted pages, so peers can drop them;
   *  undefined when the canvas is gone. */
  setPages(
    canvasId: string,
    pages: import('../shared/types.ts').CanvasPageInfo[],
  ): { pages: import('../shared/types.ts').CanvasPageInfo[]; dropped: CanvasGuide[] } | undefined {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    requireBoundary('store.setPages')
    this.remember(canvas, ['pages', 'guides', 'updatedAt'])
    const firstId = canvasPages(canvas)[0]!.id
    for (const frame of canvas.frames) {
      if (!frame.pageId) {
        frame.pageId = firstId
        recordUndo(() => {
          if (frame.pageId === firstId) delete frame.pageId
        })
        this.saveFrameLater(frame, true)
      }
    }
    /* a page-list save renames, reorders, adds or deletes pages — it never
       moves a flow start or recolors a page, which only setFlowStart and
       setPageBackground change */
    const current = canvasPages(canvas)
    const merged = pages.map(({ startFrameId: _start, background: _background, ...page }) => {
      const kept = current.find((p) => p.id === page.id)
      return {
        ...page,
        ...(kept?.startFrameId ? { startFrameId: kept.startFrameId } : {}),
        ...(kept?.background ? { background: kept.background } : {}),
      }
    })
    canvas.pages = merged
    /* a deleted page takes its guides with it */
    const kept = (guide: CanvasGuide) => merged.some((page) => page.id === guide.pageId)
    const dropped = (canvas.guides ?? []).filter((guide) => !kept(guide))
    if (dropped.length) canvas.guides = canvas.guides!.filter(kept)
    canvas.updatedAt = Date.now()
    this.saveCanvasLater(canvas)
    return { pages: merged, dropped }
  }

  /** Set (frameId) or clear (null) the frame a page's prototype starts on. */
  setFlowStart(canvasId: string, pageId: string, frameId: string | null) {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const pages = canvasPages(canvas)
    if (!pages.some((p) => p.id === pageId)) return undefined
    requireBoundary('store.setFlowStart')
    this.remember(canvas, ['pages', 'updatedAt'])
    canvas.pages = pages.map((page) => {
      if (page.id !== pageId) return page
      const { startFrameId: _previous, ...rest } = page
      return frameId ? { ...rest, startFrameId: frameId } : rest
    })
    canvas.updatedAt = Date.now()
    this.saveCanvasLater(canvas)
    return canvas.pages
  }

  /** Set (a `#rrggbb`) or clear (null) a page's own canvas color. */
  setPageBackground(canvasId: string, pageId: string, background: string | null) {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const pages = canvasPages(canvas)
    if (!pages.some((p) => p.id === pageId)) return undefined
    requireBoundary('store.setPageBackground')
    this.remember(canvas, ['pages', 'updatedAt'])
    canvas.pages = pages.map((page) => {
      if (page.id !== pageId) return page
      const { background: _previous, ...rest } = page
      return background ? { ...rest, background } : rest
    })
    canvas.updatedAt = Date.now()
    this.saveCanvasLater(canvas)
    return canvas.pages
  }

  /** Add a ruler guide, or move one that exists. Undefined when the canvas
   *  is gone; throws GuideLimitError on a canvas already holding the most. */
  setGuide(canvasId: string, guide: CanvasGuide): CanvasGuide | undefined {
    const canvas = this.canvases.get(canvasId)
    if (!canvas) return undefined
    const guides = canvas.guides ?? []
    const exists = guides.some((g) => g.id === guide.id)
    if (!exists && guides.length >= MAX_GUIDES) throw new GuideLimitError()
    requireBoundary('store.setGuide')
    this.remember(canvas, ['guides'])
    canvas.guides = exists ? guides.map((g) => (g.id === guide.id ? guide : g)) : [...guides, guide]
    this.saveCanvasLater(canvas)
    return guide
  }

  /** Remove a ruler guide; false when there was no such guide. */
  deleteGuide(canvasId: string, guideId: string): boolean {
    const canvas = this.canvases.get(canvasId)
    if (!canvas?.guides?.some((g) => g.id === guideId)) return false
    requireBoundary('store.deleteGuide')
    this.remember(canvas, ['guides'])
    canvas.guides = canvas.guides.filter((g) => g.id !== guideId)
    this.saveCanvasLater(canvas)
    return true
  }

  getCanvas(id: string) {
    return this.canvases.get(id)
  }

  /** Remove a canvas and its frames from memory + database. */
  deleteCanvas(id: string): Canvas | undefined {
    const c = this.canvases.get(id)
    if (!c) return undefined
    requireBoundary('store.deleteCanvas')
    forgetStyleVersions(id)
    const used = this.pagesUsed.get(id)
    for (const f of c.frames) this.frameIndex.delete(f.id)
    this.canvases.delete(id)
    this.pagesUsed.delete(id)
    recordUndo(() => {
      if (this.canvases.has(id)) return
      this.canvases.set(id, c)
      for (const f of c.frames) this.frameIndex.set(f.id, id)
      if (used) this.pagesUsed.set(id, used)
    })
    afterCommit(() => {
      if (this.canvases.has(id)) return
      this.revisionsUsed.delete(id)
      persist.deleteCanvas(id)
    })
    return c
  }

  /* Who may open a canvas (its owner, share link, workspace, folder and invites) is stored before
     memory changes, and the change answers only once it is: see `storeAccess`. */

  /** Take ownership of a pre-auth (unowned) canvas. No-op if already owned. */
  async claimCanvas(id: string, userId: string): Promise<Canvas | undefined> {
    const c = this.canvases.get(id)
    if (!c || c.ownerId) return undefined
    requireBoundary('store.claimCanvas')
    /* one claim wins: the row is given its owner only while it has none */
    if (!(await accessWrite(persist.claimCanvasRow(id, userId))) || this.canvases.get(id) !== c) return undefined
    c.ownerId = userId
    this.accessChanged(c, true)
    return c
  }

  /** Owner-set link policy ('none' is the default and stored as unset).
   *  Deliberately does not bump updatedAt — a privacy toggle is not a
   *  design edit. */
  async setLinkAccess(id: string, mode: LinkAccess): Promise<Canvas | undefined> {
    const c = this.canvases.get(id)
    if (!c) return undefined
    requireBoundary('store.setLinkAccess')
    if (!(await this.storeAccess(c, { linkAccess: mode }))) return undefined
    if (mode === 'none') delete c.linkAccess
    else c.linkAccess = mode
    this.accessChanged(c, false)
    return c
  }

  /* ---- workspaces ---- */

  /** File a canvas in a workspace, or take it back to its owner's personal
   *  space (undefined); `closeSharing` also takes its share link and gallery
   *  listing away, in the same write. Access checks are the caller's; like the
   *  privacy toggles this is not a design edit, so updatedAt stays put. */
  async setWorkspace(id: string, workspaceId: string | undefined, closeSharing = false): Promise<Canvas | undefined> {
    const c = this.canvases.get(id)
    if (!c) return undefined
    requireBoundary('store.setWorkspace')
    /* folders are a workspace's own: a move lands on the top level */
    const change: persist.CanvasAccessChange = { workspaceId: workspaceId ?? null, folderId: null }
    if (closeSharing) {
      change.linkAccess = 'none'
      change.unlist = true
    }
    const written = await this.storeAccess(c, change)
    if (!written) return undefined
    if (workspaceId) c.workspaceId = workspaceId
    else delete c.workspaceId
    delete c.folderId
    if (closeSharing || written.linkClosed || written.unlisted) this.closeSharing(c)
    this.accessChanged(c, true)
    return c
  }

  /** A workspace stopped sharing beyond the team, and its canvases (these) are private in the
   *  database already, share link and gallery listing (server/workspaces.ts): the copies this server
   *  holds still shared or listed follow the rows, so it is not undone with the operation. Returns
   *  the ones it changed. */
  closePublicSharing(canvasIds: readonly string[]): string[] {
    const closed: string[] = []
    for (const id of canvasIds) {
      const c = this.canvases.get(id)
      if (!c || (!c.linkAccess && c.publishedAt === undefined)) continue
      requireBoundary('store.closePublicSharing')
      closed.push(id)
      this.closeSharing(c)
    }
    return closed
  }

  /** A canvas whose share link and gallery listing are closed in the database: memory follows. */
  private closeSharing(c: Canvas) {
    delete c.linkAccess
    this.unlist(c)
  }

  /** File a canvas in a folder of its workspace, or (undefined) on its top
   *  level. Access checks are the caller's; not a design edit. */
  async setFolder(id: string, folderId: string | undefined): Promise<Canvas | undefined> {
    const c = this.canvases.get(id)
    if (!c?.workspaceId) return undefined
    requireBoundary('store.setFolder')
    if (!(await this.storeAccess(c, { folderId: folderId ?? null }))) return undefined
    if (folderId) c.folderId = folderId
    else delete c.folderId
    this.accessChanged(c, false)
    return c
  }

  /** A workspace is gone, and these canvases of it are personal again in the database already
   *  (server/workspaces.ts): the copies this server holds follow the rows. */
  detachWorkspace(canvasIds: readonly string[]) {
    for (const id of canvasIds) {
      const c = this.canvases.get(id)
      if (!c) continue
      requireBoundary('store.detachWorkspace')
      delete c.workspaceId
      delete c.folderId
      this.accessChanged(c, true)
    }
  }

  /* ---- community gallery ---- */

  /** List (or re-describe) a canvas in the gallery, or take it out (null). The gallery lists from
   *  the rows, so the listing is stored before memory changes, as an access change is
   *  (`persist.writeCanvasListing` through `accessWrite`: AccessNotSaved when Postgres did not take
   *  it, and nothing changes); memory then follows the row. Keeps the original publish date on
   *  edits so "newest" stays honest. Not a design edit, so updatedAt is left alone. */
  async listCanvas(
    id: string,
    listing: { description: string; category: CommunityCategory } | null,
  ): Promise<Canvas | undefined> {
    const c = this.canvases.get(id)
    if (!c) return undefined
    requireBoundary('store.listCanvas')
    const publishedAt = await accessWrite(
      persist.writeCanvasListing(
        id,
        listing && { description: listing.description || null, category: listing.category },
      ),
    )
    if (this.canvases.get(id) !== c) return undefined
    if (publishedAt === null || !listing) {
      this.unlist(c)
      return c
    }
    c.publishedAt = publishedAt
    c.category = listing.category
    if (listing.description) c.description = listing.description
    else delete c.description
    return c
  }

  private unlist(c: Canvas) {
    delete c.publishedAt
    delete c.description
    delete c.category
  }

  /** A gallery copy went out — the trending signal. */
  recordCommunityCopy(id: string) {
    const c = this.canvases.get(id)
    if (!c) return
    requireBoundary('store.recordCommunityCopy')
    this.remember(c, ['copyCount'])
    c.copyCount = (c.copyCount ?? 0) + 1
    this.saveCanvasLater(c)
  }

  /** Invite a user to collaborate, at `role`. Idempotent; the owner is never
   *  listed. An invite already there keeps its role: setMemberRole changes it. */
  async addMember(
    canvasId: string,
    userId: string,
    addedBy: string,
    role: CanvasRole = 'edit',
  ): Promise<Canvas | undefined> {
    const c = this.canvases.get(canvasId)
    if (!c || c.ownerId === userId || c.memberIds?.includes(userId)) return c
    requireBoundary('store.addMember')
    await accessWrite(persist.saveMember(canvasId, userId, addedBy, Date.now(), role))
    if (this.canvases.get(canvasId) !== c) return undefined
    if (!c.memberIds?.includes(userId)) {
      ;(c.memberIds ??= []).push(userId)
      if (role !== 'edit') c.memberRoles = { ...c.memberRoles, [userId]: role }
    }
    this.accessListener(canvasId, false)
    return c
  }

  /** Change what an invited member may do; false when they are not invited. */
  async setMemberRole(canvasId: string, userId: string, role: CanvasRole): Promise<boolean> {
    const c = this.canvases.get(canvasId)
    if (!c?.memberIds?.includes(userId)) return false
    requireBoundary('store.setMemberRole')
    await accessWrite(persist.saveMemberRole(canvasId, userId, role))
    if (this.canvases.get(canvasId) !== c) return false
    const { [userId]: _was, ...others } = c.memberRoles ?? {}
    const next = role === 'edit' ? others : { ...others, [userId]: role }
    if (Object.keys(next).length) c.memberRoles = next
    else delete c.memberRoles
    this.accessListener(canvasId, false)
    return true
  }

  async removeMember(canvasId: string, userId: string): Promise<boolean> {
    const c = this.canvases.get(canvasId)
    if (!c?.memberIds?.includes(userId)) return false
    requireBoundary('store.removeMember')
    await accessWrite(persist.deleteMember(canvasId, userId))
    return this.canvases.get(canvasId) === c && this.memberRemoved(canvasId, userId)
  }

  /** An invite deleted in the database already: the copy this server holds follows the row.
   *  False when it holds no such invite. */
  memberRemoved(canvasId: string, userId: string): boolean {
    const c = this.canvases.get(canvasId)
    if (!c?.memberIds?.includes(userId)) return false
    requireBoundary('store.memberRemoved')
    c.memberIds.splice(c.memberIds.indexOf(userId), 1)
    if (c.memberRoles?.[userId]) {
      const { [userId]: _gone, ...others } = c.memberRoles
      if (Object.keys(others).length) c.memberRoles = others
      else delete c.memberRoles
    }
    this.accessListener(canvasId, false)
    return true
  }

  renameCanvas(id: string, name: string) {
    const c = this.canvases.get(id)
    if (!c) return undefined
    requireBoundary('store.renameCanvas')
    this.remember(c, ['name', 'updatedAt'])
    c.name = name
    c.updatedAt = Date.now()
    this.saveCanvasLater(c)
    return c
  }

  getComponents(canvasId: string): ComponentDef[] {
    return this.canvases.get(canvasId)?.components ?? []
  }

  /** Shared CSS can change layout without changing the stored frame HTML. */
  private bumpSharedStyles(canvas: Canvas, dependencies: readonly string[], includeLoaded = true) {
    if (!dependencies.length) return
    for (const dependency of dependencies) bumpStyle(canvas.id, dependency)
    afterCommit(() => {
      for (const frame of canvas.frames) {
        if (frame.heightMode !== 'hug' || (!includeLoaded && htmlLoaded(frame))) continue
        for (const dependency of dependencies) scheduleHeightFit?.(frame.id, dependency)
      }
    })
  }

  /** Add or replace by id; the database hears at the commit. Definitions are replaced,
   *  never changed in place, so the one this replaced is what an undo puts back. */
  saveComponent(canvasId: string, def: ComponentDef) {
    const c = this.canvases.get(canvasId)
    if (!c) return
    requireBoundary('store.saveComponent')
    const list = (c.components ??= [])
    const at = list.findIndex((existing) => existing.id === def.id)
    const replaced = at === -1 ? undefined : list[at]
    markRenderRev(def, replaced)
    if (at === -1) list.push(def)
    else list[at] = def
    /* its stylesheet is part of every render of a frame using it, and so is its markup: a
       frame stores a reference to it, not the markup (server/styleVersion.ts, frameRest.ts) */
    const stylesChanged = !replaced || replaced.css !== def.css || replaced.head.join('\n') !== def.head.join('\n')
    if (stylesChanged || !rendersSame(replaced, def)) {
      // Loaded instances are measured after propagation rewrites their markup.
      this.bumpSharedStyles(c, [componentDependency(def.id)], stylesChanged)
    }
    recordUndo(() => {
      /* saved again since by someone else: theirs stands */
      const now = c.components?.indexOf(def) ?? -1
      if (now === -1) return
      if (replaced) c.components![now] = replaced
      else c.components!.splice(now, 1)
    })
    /* a definition replaced again before the commit was never the stored one */
    afterCommit(() => {
      if (this.canvases.get(canvasId) !== c || !c.components?.includes(def)) return
      persist.saveComponent(canvasId, def, this.revisionsUsed.has(canvasId))
    })
  }

  deleteComponent(canvasId: string, id: string): boolean {
    const c = this.canvases.get(canvasId)
    const at = c?.components?.findIndex((def) => def.id === id) ?? -1
    if (!c?.components || at === -1) return false
    requireBoundary('store.deleteComponent')
    bumpStyle(canvasId, componentDependency(id))
    const [removed] = c.components.splice(at, 1)
    recordUndo(() => {
      const list = (c.components ??= [])
      if (removed && !list.some((def) => def.id === id)) list.splice(Math.min(at, list.length), 0, removed)
    })
    afterCommit(() => {
      if (!c.components?.some((def) => def.id === id)) persist.deleteComponent(canvasId, id)
    })
    return true
  }

  getGuidelines(canvasId: string): GuidelineDoc[] {
    return this.canvases.get(canvasId)?.guidelines ?? []
  }

  /** Upsert a design doc by name. New docs without a position are auto-placed
   *  as a card to the left of the frames, stacked downward. */
  setGuideline(
    canvasId: string,
    name: string,
    markdown: string,
    by: string,
    pos?: { x: number; y: number },
    title?: string,
  ): GuidelineDoc | undefined {
    const c = this.canvases.get(canvasId)
    if (!c) return undefined
    requireBoundary('store.setGuideline')
    this.remember(c, ['guidelines', 'updatedAt'], true)
    const docs = (c.guidelines ??= [])
    const now = Date.now()
    let doc = docs.find((d) => d.name === name)
    if (doc) {
      doc.markdown = markdown
      doc.updatedAt = now
      doc.updatedBy = by
      if (pos) Object.assign(doc, pos)
      if (title !== undefined) doc.title = title || undefined
    } else {
      const placed = pos ?? this.placeGuideline(c, docs.length)
      doc = { name, markdown, ...(title ? { title } : {}), updatedAt: now, updatedBy: by, ...placed }
      docs.push(doc)
      docs.sort((a, b) => a.name.localeCompare(b.name))
    }
    c.updatedAt = now
    const saved = doc
    afterCommit(() => persist.saveGuideline(canvasId, saved))
    this.saveCanvasLater(c)
    return doc
  }

  private placeGuideline(c: Canvas, index: number): { x: number; y: number } {
    const CARD_W = 360
    if (!c.frames.length) return { x: 120, y: 120 + index * 380 }
    const minX = Math.min(...c.frames.map((f) => f.x))
    const minY = Math.min(...c.frames.map((f) => f.y))
    return { x: minX - CARD_W - 100, y: minY + index * 380 }
  }

  /** Patch card position / display title; content and history stay untouched. */
  patchGuideline(
    canvasId: string,
    name: string,
    patch: { x?: number; y?: number; title?: string },
  ): GuidelineDoc | undefined {
    const c = this.canvases.get(canvasId)
    const doc = c?.guidelines?.find((d) => d.name === name)
    if (!c || !doc) return undefined
    requireBoundary('store.patchGuideline')
    const before = { x: doc.x, y: doc.y, title: doc.title }
    recordUndo(() => Object.assign(doc, before))
    if (patch.x !== undefined) doc.x = patch.x
    if (patch.y !== undefined) doc.y = patch.y
    if (patch.title !== undefined) doc.title = patch.title || undefined
    afterCommit(() => persist.saveGuideline(canvasId, doc))
    return doc
  }

  deleteGuideline(canvasId: string, name: string): boolean {
    const c = this.canvases.get(canvasId)
    const idx = c?.guidelines?.findIndex((d) => d.name === name) ?? -1
    if (!c || idx === -1) return false
    requireBoundary('store.deleteGuideline')
    this.remember(c, ['guidelines', 'updatedAt'])
    c.guidelines!.splice(idx, 1)
    c.updatedAt = Date.now()
    afterCommit(() => persist.deleteGuideline(canvasId, name))
    this.saveCanvasLater(c)
    return true
  }

  getTokens(canvasId: string): DesignToken[] {
    return this.canvases.get(canvasId)?.tokens ?? []
  }

  /** Upsert tokens by name: a new one lands at the end of its canvas's
   *  order, an existing one keeps its place unless the patch moves it. */
  setTokens(
    canvasId: string,
    inputs: (Pick<DesignToken, 'name' | 'type' | 'value'> & {
      themes?: Record<string, string>
      description?: string
      order?: number
    })[],
    by: string,
  ): DesignToken[] | undefined {
    const c = this.canvases.get(canvasId)
    if (!c) return undefined
    requireBoundary('store.setTokens')
    this.bumpSharedStyles(
      c,
      inputs.map((input) => tokenDependency(input.name)),
    )
    this.remember(c, ['tokens', 'updatedAt'], true)
    const tokens = (c.tokens ??= [])
    const now = Date.now()
    const written: DesignToken[] = []
    for (const input of inputs) {
      let token = tokens.find((t) => t.name === input.name)
      if (token) {
        token.type = input.type
        token.value = input.value
        token.themes = input.themes && Object.keys(input.themes).length ? input.themes : undefined
        token.description = input.description || undefined
        if (input.order !== undefined) token.order = input.order
        token.updatedAt = now
        token.updatedBy = by
      } else {
        const last = tokens.reduce((max, t) => Math.max(max, t.order), 0)
        token = {
          name: input.name,
          type: input.type,
          value: input.value,
          ...(input.themes && Object.keys(input.themes).length ? { themes: input.themes } : {}),
          ...(input.description ? { description: input.description } : {}),
          order: input.order ?? last + 1,
          updatedAt: now,
          updatedBy: by,
        }
        tokens.push(token)
      }
      const saved = token
      afterCommit(() => persist.saveToken(canvasId, saved))
      written.push(token)
    }
    tokens.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
    c.updatedAt = now
    this.saveCanvasLater(c)
    return written
  }

  /** Rename a token in place: its order and description ride along. */
  renameToken(canvasId: string, name: string, newName: string, by: string): DesignToken | undefined {
    const c = this.canvases.get(canvasId)
    const token = c?.tokens?.find((t) => t.name === name)
    if (!c || !token) return undefined
    requireBoundary('store.renameToken')
    this.bumpSharedStyles(c, [tokenDependency(name), tokenDependency(newName)])
    /* the whole list, as setTokens keeps it: an undo of a later setTokens in the same
       transaction puts back a copy of the list, which an undo of this token alone would miss */
    this.remember(c, ['tokens', 'updatedAt'], true)
    afterCommit(() => persist.deleteToken(canvasId, name))
    token.name = newName
    token.updatedAt = Date.now()
    token.updatedBy = by
    afterCommit(() => persist.saveToken(canvasId, token))
    c.updatedAt = token.updatedAt
    this.saveCanvasLater(c)
    return token
  }

  getTokenThemes(canvasId: string): string[] {
    return this.canvases.get(canvasId)?.tokenThemes ?? []
  }

  /** Replace the theme list; tokens drop the values of themes that left. */
  setTokenThemes(canvasId: string, themes: string[], by: string): string[] | undefined {
    const c = this.canvases.get(canvasId)
    if (!c) return undefined
    requireBoundary('store.setTokenThemes')
    this.bumpSharedStyles(c, [THEMES_DEPENDENCY])
    this.remember(c, ['tokens', 'tokenThemes', 'updatedAt'], true)
    c.tokenThemes = themes.length ? [...themes] : undefined
    const now = Date.now()
    for (const token of c.tokens ?? []) {
      if (!token.themes) continue
      const kept = Object.fromEntries(Object.entries(token.themes).filter(([theme]) => themes.includes(theme)))
      if (Object.keys(kept).length === Object.keys(token.themes).length) continue
      token.themes = Object.keys(kept).length ? kept : undefined
      token.updatedAt = now
      token.updatedBy = by
      afterCommit(() => persist.saveToken(canvasId, token))
    }
    c.updatedAt = now
    this.saveCanvasLater(c)
    return themes
  }

  /** Rename a theme: the list entry and every token's value under it. */
  renameTokenTheme(canvasId: string, from: string, to: string, by: string): boolean {
    const c = this.canvases.get(canvasId)
    if (!c || !c.tokenThemes?.includes(from)) return false
    requireBoundary('store.renameTokenTheme')
    this.bumpSharedStyles(c, [THEMES_DEPENDENCY])
    this.remember(c, ['tokens', 'tokenThemes', 'updatedAt'], true)
    c.tokenThemes = c.tokenThemes.map((theme) => (theme === from ? to : theme))
    const now = Date.now()
    for (const token of c.tokens ?? []) {
      if (!token.themes || !(from in token.themes)) continue
      const { [from]: moved, ...rest } = token.themes
      token.themes = { ...rest, ...(moved === undefined ? {} : { [to]: moved }) }
      token.updatedAt = now
      token.updatedBy = by
      afterCommit(() => persist.saveToken(canvasId, token))
    }
    c.updatedAt = now
    this.saveCanvasLater(c)
    return true
  }

  deleteToken(canvasId: string, name: string): boolean {
    const c = this.canvases.get(canvasId)
    const idx = c?.tokens?.findIndex((t) => t.name === name) ?? -1
    if (!c || idx === -1) return false
    requireBoundary('store.deleteToken')
    this.bumpSharedStyles(c, [tokenDependency(name)])
    this.remember(c, ['tokens', 'updatedAt'])
    c.tokens!.splice(idx, 1)
    c.updatedAt = Date.now()
    afterCommit(() => persist.deleteToken(canvasId, name))
    this.saveCanvasLater(c)
    return true
  }

  getReferences(canvasId: string): MemoryReference[] {
    return this.canvases.get(canvasId)?.references ?? []
  }

  /** Pin a frame to Memory: snapshot its document now, decoupled from the frame and from
   *  the canvas's tokens and components, so it is composed here (shared/frameCompose.ts). */
  addReference(canvasId: string, frame: Frame, by: string): MemoryReference | undefined {
    const c = this.canvases.get(canvasId)
    if (!c) return undefined
    const ref: MemoryReference = {
      id: nanoid(10),
      frameId: frame.id,
      title: frame.name,
      html: composeFrameHtml(frame.html, {
        tokens: c.tokens ?? [],
        themes: c.tokenThemes ?? [],
        components: c.components ?? [],
      }),
      width: frame.width,
      height: frame.height,
      pinnedBy: by,
      pinnedAt: Date.now(),
    }
    requireBoundary('store.addReference')
    this.remember(c, ['references'])
    ;(c.references ??= []).unshift(ref)
    afterCommit(() => persist.saveReference(canvasId, ref))
    return ref
  }

  deleteReference(canvasId: string, id: string): MemoryReference | undefined {
    const c = this.canvases.get(canvasId)
    const idx = c?.references?.findIndex((r) => r.id === id) ?? -1
    if (!c || idx === -1) return undefined
    requireBoundary('store.deleteReference')
    this.remember(c, ['references'])
    const [ref] = c.references!.splice(idx, 1)
    afterCommit(() => persist.deleteReference(id))
    return ref
  }

  getFrame(frameId: string): Frame | undefined {
    const canvasId = this.frameIndex.get(frameId)
    if (!canvasId) return undefined
    return this.canvases.get(canvasId)?.frames.find((f) => f.id === frameId)
  }

  createFrame(
    canvasId: string,
    input: {
      name: string
      pageId?: string
      x?: number
      y?: number
      width?: number
      height?: number
      heightMode?: Frame['heightMode']
      html?: string
      demo?: boolean
      hidden?: boolean
      locked?: boolean
      /** where it stacks (undo brings a deleted frame back to its place);
       *  in front of everything on the page when unset */
      z?: number
      rotation?: number
    },
    by: string,
  ): Frame | undefined {
    const c = this.canvases.get(canvasId)
    if (!c) return undefined
    const pageId = input.pageId ?? canvasPages(c)[0]!.id
    if (!canvasPages(c).some((page) => page.id === pageId)) return undefined
    const frames = pageFrames(c, pageId)
    const now = Date.now()
    // auto-place: to the right of the right-most frame
    let x = input.x
    let y = input.y
    if (x === undefined || y === undefined) {
      const rightmost = frames.reduce((mx, f) => Math.max(mx, f.x + f.width), 0)
      x ??= frames.length ? rightmost + 80 : 120
      y ??= 120
    }
    const frame: Frame = {
      id: nanoid(10),
      canvasId,
      pageId,
      name: input.name,
      x,
      y,
      width: input.width ?? 640,
      height: input.height ?? 480,
      html: input.html ?? '',
      createdAt: now,
      updatedAt: now,
      updatedBy: by,
      z: input.z ?? frontOf(frames) ?? now,
    }
    if (input.heightMode) frame.heightMode = input.heightMode
    if (input.demo) frame.demo = true
    if (input.hidden) frame.hidden = true
    if (input.locked) frame.locked = true
    if (input.rotation) frame.rotation = input.rotation
    requireBoundary('store.createFrame')
    c.frames.push(frame)
    c.frames.sort(byStack)
    this.frameIndex.set(frame.id, canvasId)
    recordUndo(() => {
      const at = c.frames.indexOf(frame)
      if (at !== -1) c.frames.splice(at, 1)
      if (this.frameIndex.get(frame.id) === canvasId) this.frameIndex.delete(frame.id)
    })
    this.touchCanvas(c, now)
    this.saveFrameLater(frame, true)
    this.saveCanvasLater(c)
    requestHeightFit(frame)
    return frame
  }

  updateFrame(
    frameId: string,
    patch: Partial<
      Pick<
        Frame,
        | 'name'
        | 'pageId'
        | 'x'
        | 'y'
        | 'width'
        | 'height'
        | 'heightMode'
        | 'html'
        | 'hidden'
        | 'locked'
        | 'z'
        | 'rotation'
        | 'approval'
      >
    >,
    by: string,
    opts: {
      /** the html change only marks elements up (a `data-doop-id` stamp):
       *  nothing a reviewer signed off on moved, so sign-off stands */
      annotation?: boolean
      /** The explicit fitter validated this height at the final width. */
      heightMeasured?: boolean
    } = {},
  ): Frame | undefined {
    const frame = this.getFrame(frameId)
    if (!frame) return undefined
    if (
      patch.pageId !== undefined &&
      !canvasPages(this.canvases.get(frame.canvasId)!).some((p) => p.id === patch.pageId)
    )
      return undefined
    const designChanged =
      !opts.annotation &&
      (['html', 'width', 'height'] as const).some((key) => patch[key] !== undefined && patch[key] !== frame[key])
    const refit =
      !opts.heightMeasured &&
      (patch.heightMode ?? frame.heightMode) === 'hug' &&
      (frame.heightMode !== 'hug' ||
        (patch.width !== undefined && patch.width !== frame.width) ||
        (patch.html !== undefined && (!htmlLoaded(frame) || patch.html !== frame.html)))
    const c = this.canvases.get(frame.canvasId)!
    requireBoundary('store.updateFrame')
    const before = inTransaction() ? frameState(frame) : undefined
    /* a frame moved to another page lands in front there, as Figma does */
    if (patch.pageId !== undefined && patch.pageId !== frame.pageId && patch.z === undefined)
      patch = { ...patch, z: frontOf(pageFrames(c, patch.pageId)) ?? frame.z }
    Object.assign(frame, patch)
    if (patch.heightMode !== undefined) delete frame.heightFitFailed
    if (patch.z !== undefined) c.frames.sort(byStack)
    // All writers (including streams, sync and restores) invalidate sign-off.
    if (designChanged && frame.approval && isApproved(frame.approval)) frame.approval = reopenedRecord(frame.approval)
    // Also serves as the optimistic-save version, including writes in the same millisecond.
    // An annotation moves the version a step and leaves the author: nobody edited the design.
    frame.updatedAt = opts.annotation ? frame.updatedAt + 1 : Math.max(Date.now(), frame.updatedAt + 1)
    if (!opts.annotation) frame.updatedBy = by
    const stamp = frame.updatedAt
    const restacked = patch.z !== undefined
    if (before)
      recordUndo(({ yielded, repair }) => {
        /* written again since by someone else (this one awaited meanwhile), or gone: theirs stands */
        if (this.getFrame(frame.id) !== frame || frame.updatedAt !== stamp) return
        restoreFrame(frame, before)
        if (restacked) c.frames.sort(byStack)
        /* a write already on its debounce may have stored this frame while the operation
           awaited: the row goes back to what the frame is again, once every undo has run,
           and only if the frame is still there (one this transaction created is not) */
        if (yielded && before.loaded)
          repair(`frame:${frame.id}`, () => {
            if (this.getFrame(frame.id) === frame) persist.saveFrame(frame)
          })
      })
    /* an annotation changed nothing anyone sees: the canvas is no more recent for it */
    if (!opts.annotation) this.touchCanvas(c, stamp)
    this.saveFrameLater(frame) // debounced: streaming appends land as one write per burst
    this.saveCanvasLater(c)
    if (refit) requestHeightFit(frame)
    return frame
  }

  /** A loaded frame rendered again from the source it has: a component it uses changed its
   *  markup, and what the frame stores (a reference to that component) did not. Memory
   *  only: no row is written and `updatedAt` stays, since nothing a save could conflict
   *  with moved. `rendered` moves instead, so a browser can tell this rendering from an
   *  older one of the same version (src/lib/store.ts `upsertFrame`), and a cached image of
   *  the older one is retired (server/styleVersion.ts). */
  rerenderFrame(frameId: string, html: string): Frame | undefined {
    const frame = this.getFrame(frameId)
    if (!frame || !htmlLoaded(frame)) return undefined
    requireBoundary('store.rerenderFrame')
    const before = { html: frame.html, rendered: frame.rendered }
    const stamp = frame.updatedAt
    const mark = Math.max(Date.now(), (frame.rendered ?? 0) + 1)
    frame.html = html
    frame.rendered = mark
    requestHeightFit(frame)
    recordUndo(() => {
      /* written or rendered again since, dropped from memory, or gone: that state stands */
      if (this.getFrame(frame.id) !== frame || !htmlLoaded(frame)) return
      if (frame.updatedAt !== stamp || frame.rendered !== mark) return
      frame.html = before.html
      if (before.rendered === undefined) delete frame.rendered
      else frame.rendered = before.rendered
    })
    return frame
  }

  /** A measured height is derived from the design, so it keeps the edit version and author. */
  applyHugHeight(frameId: string, height: number | undefined): Frame | undefined {
    const frame = this.getFrame(frameId)
    if (frame?.heightMode !== 'hug') return undefined
    requireBoundary('store.applyHugHeight')
    const before = { height: frame.height, heightFitFailed: frame.heightFitFailed, rendered: frame.rendered }
    const updatedAt = frame.updatedAt
    const rendered = Math.max(Date.now(), (frame.rendered ?? 0) + 1)
    frame.height = height ?? frame.height
    frame.heightFitFailed = height === undefined
    frame.rendered = rendered
    recordUndo(() => {
      if (this.getFrame(frameId) === frame && frame.updatedAt === updatedAt && frame.rendered === rendered)
        Object.assign(frame, before)
    })
    if (frame.height !== before.height) this.saveFrameLater(frame)
    return frame
  }

  deleteFrame(frameId: string): Frame | undefined {
    const canvasId = this.frameIndex.get(frameId)
    if (!canvasId) return undefined
    const c = this.canvases.get(canvasId)
    if (!c) return undefined
    const idx = c.frames.findIndex((f) => f.id === frameId)
    if (idx === -1) return undefined
    requireBoundary('store.deleteFrame')
    const [frame] = c.frames.splice(idx, 1)
    this.frameIndex.delete(frameId)
    recordUndo(() => {
      if (!frame || this.canvases.get(canvasId) !== c || this.frameIndex.has(frameId)) return
      c.frames.push(frame)
      c.frames.sort(byStack)
      this.frameIndex.set(frameId, canvasId)
    })
    this.touchCanvas(c, Date.now())
    afterCommit(() => {
      if (!this.frameIndex.has(frameId)) persist.deleteFrame(frameId)
    })
    this.saveCanvasLater(c)
    return frame
  }
}

export const store = new Store()

/** A copy is previewed by the copy of the frame its source was. */
function copiedPreview(source: Canvas, frameIds: ReadonlyMap<string, string>): Partial<Canvas> {
  const thumbnail = source.thumbnailFrameId && frameIds.get(source.thumbnailFrameId)
  const preview = source.previewFrameId ? frameIds.get(source.previewFrameId) : source.previewFrameId
  return {
    ...(thumbnail ? { thumbnailFrameId: thumbnail } : {}),
    ...(preview !== undefined ? { previewFrameId: preview } : {}),
  }
}
