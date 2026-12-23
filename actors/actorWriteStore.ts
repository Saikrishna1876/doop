import { HostFault, MAX_COMPONENT_HISTORY, markRenderRev, type ComponentDef } from '../shared/components.ts'
import { usedComponentIds } from '../shared/frameCompose.ts'
import type { FrameWriteStore } from '../shared/framePipeline.ts'
import { needsWaking, readStored, type StoredRead } from '../shared/frameWake.ts'
import { ParseBudgetError, type ParseBudget, type ParseLimits } from '../shared/parseBudget.ts'
import { storedFrame, writeComponent, type SqlDatabase } from './actor-db/rows.ts'
import { ActorDefinitions } from './actorDefinitions.ts'
import { DOOP_ATTR } from '../shared/doopAttrs.ts'

/**
 * A canvas actor's SQLite as the frame-write pipeline reads and writes a canvas
 * (shared/framePipeline.ts): the definitions in `components` (read the one way the actor
 * reads them, actors/actorDefinitions.ts), their earlier states in `component_revisions`, and
 * frames' HTML in `frames`, where it is kept at rest. Every method is synchronous, as the
 * pipeline needs (actors/actor-db/rows.ts). It opens no transaction: whoever runs a write runs
 * the pipeline and the frame's own write inside one, so a definition saved here and the
 * frame that made it land or roll back together.
 *
 * Made for one write and thrown away. It starts from the definitions the actor holds and
 * replaces them in a list of its own as the write saves them (a definition is replaced,
 * never changed in place). So a write that is rolled back leaves what the actor holds as it
 * was, and one that is committed says so (`committed`), which drops what the actor holds of
 * exactly the definitions it wrote. `saved` lists what the write saved, for whoever commits
 * it to tell someone.
 *
 * A frame is read the way the actor reads one for anybody (`readStored`,
 * shared/frameWake.ts), strictly: what a reader would be shown in place of the frame (the
 * parse budget having stopped the read, the frame being unreadable, the storage failing)
 * refuses the write, which is never compared with something standing in for a frame. (A
 * frame the write only looks into is read as anyone is shown it, and refused by its budget
 * alone: `frameHoldsMain`.) Each frame is read once a write, whatever came of it: the same frame and the same definitions
 * give the same read, or the same refusal, until the write saves a definition the read was
 * made from.
 */

export interface WriteSettings {
  /** component stylesheets are not stored in frames (the server's `DOOP_LEAN_FRAME_STORAGE`) */
  leanFrames: boolean
  /** frames are stored with their instances as references (`DOOP_COMPACT_FRAME_STORAGE`) */
  compactFrames: boolean
}

export interface WriteStoreOptions {
  /** the definitions the actor holds, and with them what it has rendered of frames writes
   *  looked into; read from the database for this write alone, without */
  definitions?: ActorDefinitions
  /** the parse budget the write runs on */
  budget?: ParseBudget
  /** the limits the frames a write only looks into are rendered within, all of them
   *  together, on one budget apart from the write's: the budget's own limits, without */
  otherLimits?: ParseLimits
}

/** A frame the write has to read rendered cannot be rendered whole. The write is refused:
 *  what would be derived from it (a main's template) would take a placeholder, or an
 *  instance left on an old revision, for the frame's own markup. */
export class UnrenderableFrameError extends Error {
  readonly frameId: string

  constructor(frameId: string, why: string) {
    super(`frame ${frameId} cannot be rendered whole (${why}), so nothing can be derived from it`)
    this.frameId = frameId

    this.name = 'UnrenderableFrameError'
  }
}

/** A frame the write does not write, and had to look into (it may hold a component's
 *  main), could not be rendered within the parse budget such frames have. */
export class OtherFrameBudgetError extends Error {
  readonly frameId: string

  constructor(frameId: string, cause: ParseBudgetError) {
    super(
      `frame ${frameId}, which this write had to look into for a component's main, could not be read: ${cause.message}`,
      {
        cause,
      },
    )
    this.frameId = frameId

    this.name = 'OtherFrameBudgetError'
  }
}

/** Where a write's definitions stood at some point (`ActorWriteStore.mark`). */
export interface WriteMark {
  definitions: ComponentDef[]
  saved: ComponentDef[]
  written: Set<string>
}

/** What came of reading a frame for the write, kept for the write: the frame, with the
 *  components it was rendered from (every one of them where a reference in it found
 *  nothing, since any definition saved could be the one), or the refusal it ended in. */
type Outcome = { read: StoredRead; from: ReadonlySet<string> | 'any' } | { refused: unknown }

const quiet = () => {}

export class ActorWriteStore implements FrameWriteStore {
  /** the definitions this write saved, in the order it saved them, each as it last stood */
  readonly saved: ComponentDef[] = []
  private readonly held: ActorDefinitions
  private readonly definitions: ComponentDef[]
  /* what the actor's definitions were at when the write began */
  private readonly began: number
  /* the one budget every frame this write only looks into is rendered on, apart from its own */
  private readonly apart: (<T>(work: () => T) => T) | undefined
  /* the components whose rows this write wrote */
  private readonly written = new Set<string>()
  /* what `frames` holds of a frame, read once a write: undefined for a frame it does not hold */
  private readonly stored = new Map<string, { html: string; updatedAt: number } | undefined>()
  private readonly outcomes = new Map<string, Outcome>()

  protected readonly db: SqlDatabase
  readonly canvasId: string
  private readonly settings: WriteSettings

  constructor(
    db: SqlDatabase,
    canvasId: string,
    settings: WriteSettings,
    { definitions = new ActorDefinitions(db), budget, otherLimits }: WriteStoreOptions = {},
  ) {
    this.db = db
    this.canvasId = canvasId
    this.settings = settings

    this.held = definitions
    this.definitions = definitions.read()
    this.began = definitions.revision()
    this.apart = budget?.separate(otherLimits)
  }

  get leanFrames(): boolean {
    return this.settings.leanFrames
  }

  get compactFrames(): boolean {
    return this.settings.compactFrames
  }

  components(): readonly ComponentDef[] {
    return this.definitions
  }

  /**
   * Is the component's main in this frame, one the write does not write? The server asks
   * the frame as its memory holds it, which is the frame as anyone is shown it: rendered, a
   * reference that cannot be rendered a placeholder. That frame is what answers here. Only
   * a frame whose stored text does not hold the component's id anywhere is answered no
   * without rendering it: a main's marker carries the id however it is escaped, so that
   * cannot miss one, and an id that is there for another reason only costs the render.
   * The frames a write looks into this way are rendered on one parse budget between them,
   * apart from the write's own (they are not the write's frames, and one is often the
   * largest on the canvas), and what a render gives is kept with the actor's definitions
   * for the writes after this one. Only that budget stopping a render refuses the write,
   * saying which frame could not be read (`OtherFrameBudgetError`).
   */
  frameHoldsMain(frameId: string, componentId: string): boolean {
    const stored = this.storedFrame(frameId)
    if (!stored || !stored.html.includes(componentId)) return false
    const read = this.once(`looked into ${frameId}`, () => this.other(frameId, stored))
    return read.html.includes(`${DOOP_ATTR.component}="${componentId}"`)
  }

  /** The frame rendered, as the server's memory holds it, for a write that derives
   *  something from it. One that cannot be rendered whole refuses the write
   *  (`UnrenderableFrameError`). */
  frameHtml(frameId: string): string | undefined {
    const read = this.own(frameId)
    if (!read) return undefined
    if (read.failure !== undefined) throw new UnrenderableFrameError(frameId, read.failure)
    if (read.lost) throw new UnrenderableFrameError(frameId, `${read.lost} of its component references are lost`)
    return read.html
  }

  /** The frame as a reader is shown it: rendered, a reference that cannot be rendered kept
   *  as a placeholder, every reference a placeholder when rendering throws. What a write
   *  compares itself with, never what it derives anything from. */
  readHtml(frameId: string): string | undefined {
    return this.own(frameId)?.html
  }

  saveComponent(def: ComponentDef): void {
    const defs = this.definitions
    const at = defs.findIndex((candidate) => candidate.id === def.id)
    const replaced = at === -1 ? undefined : defs[at]
    /* as every store that saves a definition marks it (shared/components.ts) */
    markRenderRev(def, replaced)
    if (at === -1) defs.push(def)
    else defs[at] = def
    const listed = this.saved.findIndex((candidate) => candidate.id === def.id)
    if (listed !== -1) this.saved.splice(listed, 1)
    this.saved.push(def)
    /* a frame read from the definition this replaces is read again when next asked for;
       a refusal names nothing it came of, so every one is tried again */
    for (const [key, outcome] of this.outcomes) {
      const stands = 'read' in outcome && outcome.from !== 'any' && !outcome.from.has(def.id)
      if (!stands) this.outcomes.delete(key)
    }

    const { history, ...definition } = def
    /* the earlier states this save adds: the one before it had the rest, and they are kept */
    const had = new Set(replaced?.history.map((snapshot) => snapshot.rev))
    const added = history.filter((snapshot) => !had.has(snapshot.rev))
    writeComponent(
      this.db,
      { id: def.id, rev: def.rev, updatedAt: def.updatedAt, def: definition },
      added.map((snapshot) => ({ componentId: def.id, rev: snapshot.rev, snapshot: { ...snapshot } })),
      /* the newest few stay, which is what a definition carries; nothing to prune without a new one */
      added.length ? { keep: MAX_COMPONENT_HISTORY } : {},
    )
    this.written.add(def.id)
  }

  /**
   * The write's transaction committed: what the actor holds of the definitions this write
   * wrote is dropped, to be read again from the rows as they now are. Their version alone
   * would not show every change (a definition saved again within a millisecond, at the
   * revision it had). Not called for a write that is rolled back: the rows are as they
   * were, and so is what the actor holds.
   */
  committed(): void {
    for (const id of this.written) this.held.forget(id)
  }

  /** A frame as anyone is shown it, read as a frame the write looks into (on the budget such
   *  frames share, apart from the write's own): its stored text where nothing in it needs
   *  rendering. Undefined for a frame that is not held. */
  protected lookInto(frameId: string): string | undefined {
    const stored = this.storedFrame(frameId)
    if (!stored) return undefined
    return this.once(`looked into ${frameId}`, () => this.other(frameId, stored)).html
  }

  /** Where the write's definitions stand, for a part of it that may be undone (`rewind`). */
  protected mark(): WriteMark {
    return { definitions: [...this.definitions], saved: [...this.saved], written: new Set(this.written) }
  }

  /** Back to a `mark`, once the rows the part wrote are back as they were: what it saved is
   *  forgotten, and every frame is read from its row again. */
  protected rewind(mark: WriteMark): void {
    this.definitions.splice(0, this.definitions.length, ...mark.definitions)
    this.saved.splice(0, this.saved.length, ...mark.saved)
    this.written.clear()
    for (const id of mark.written) this.written.add(id)
    this.stored.clear()
    this.outcomes.clear()
  }

  /** A frame this write has written: read from its row again when next asked for. */
  protected forgetFrame(frameId: string): void {
    this.stored.delete(frameId)
    this.outcomes.delete(`own ${frameId}`)
    this.outcomes.delete(`looked into ${frameId}`)
  }

  /** A frame of the write's own, read on the write's budget; undefined for one that is not held. */
  private own(frameId: string): StoredRead | undefined {
    const stored = this.storedFrame(frameId)
    if (!stored) return undefined
    return this.once(`own ${frameId}`, () => this.render(frameId, stored.html, true))
  }

  /** A frame the write does not write: from the writes before this one where the frame and
   *  the definitions are what they were then, else rendered apart from the write's budget. */
  private other(frameId: string, stored: { html: string; updatedAt: number }): StoredRead {
    /* a frame with nothing to render is its stored text: nothing to work out, or to keep */
    if (!needsWaking(stored.html, this.definitions)) return { html: stored.html }
    /* until this write saves a definition, it renders from the ones the actor holds */
    const shared = this.saved.length === 0
    const before = shared ? this.held.renderedFrame(frameId, stored.updatedAt) : undefined
    if (before) return before
    let read: StoredRead
    try {
      const render = () => this.render(frameId, stored.html, 'budget')
      read = this.apart ? this.apart(render) : render()
    } catch (error) {
      if (error instanceof ParseBudgetError) throw new OtherFrameBudgetError(frameId, error)
      throw error
    }
    /* kept whole, with what the read said of it; a read that failed is not kept */
    if (shared) this.held.keepRenderedFrame(frameId, stored.updatedAt, read, this.began)
    return read
  }

  /** `strict`: everything a reader would be shown in place of the frame refuses the write
   *  (the write's own frame), or the parse budget alone does (a frame it looks into). */
  private render(frameId: string, stored: string, strict: true | 'budget'): StoredRead {
    return readStored(stored, this.definitions, `canvas ${this.canvasId} frame ${frameId}`, {
      notify: quiet,
      strict,
    })
  }

  /** What one kind of read of a frame comes to (the write's own frame, or one it looks
   *  into: they are read on different budgets and by different rules), worked out once a
   *  write: the read, or the refusal, which is thrown again each time. A fault of the
   *  storage is no outcome of the frame's and is not kept. */
  private once(key: string, read: () => StoredRead): StoredRead {
    const kept = this.outcomes.get(key)
    if (kept) {
      if ('refused' in kept) throw kept.refused
      return kept.read
    }
    try {
      const fresh = read()
      const from = fresh.html.includes(DOOP_ATTR.lostUse) ? 'any' : usedComponentIds(fresh.html)
      this.outcomes.set(key, { read: fresh, from })
      return fresh
    } catch (error) {
      if (!(error instanceof HostFault)) this.outcomes.set(key, { refused: error })
      throw error
    }
  }

  private storedFrame(frameId: string): { html: string; updatedAt: number } | undefined {
    if (!this.stored.has(frameId)) this.stored.set(frameId, storedFrame(this.db, frameId))
    return this.stored.get(frameId)
  }
}
