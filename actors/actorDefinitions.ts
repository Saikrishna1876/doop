import { MAX_COMPONENT_HISTORY, type ComponentDef, type ComponentSnapshot } from '../shared/components.ts'
import type { StoredRead } from '../shared/frameWake.ts'
import { componentDefinitions, componentVersions, keptSnapshots, type SqlDatabase } from './actor-db/rows.ts'

/**
 * A canvas's component definitions as its actor's SQLite keeps them, read the one way
 * everything in the actor that runs the engine reads them: frames rendered for a reader
 * (`CanvasActor.renderedFrames`) and a frame write prepared (actors/actorWriteStore.ts).
 *
 * Kept while the actor is awake, a definition at a time: each read asks which components
 * there are and at which version (a small read at any canvas size) and reads again only
 * the ones not held at that version. So a definition is the same object from call to call
 * until it changes, which is what the engine's own caches go by (a parsed template by its
 * text, a reference kept by the definitions it was made from: shared/frameRest.ts).
 *
 * A definition's earlier revisions are not read with it. They are up to twenty states of
 * its whole markup, and the engine reads them in two cases only: an instance written out
 * at an older revision, and a definition that has lost its markup. So `history` is read
 * from SQLite the first time something reads it, for that component alone, and kept from
 * then on (actors/actor-db/rows.ts reads synchronously, as the engine does). That read can
 * fail in the middle of a render, where the engine takes a definition for a plain object:
 * it fails as a `StorageError`, which nothing that turns a failed render into placeholders
 * catches, so a storage fault fails the call and is never shown as a lost component. A copy
 * of a definition made by spreading it reads its history too; the write pipeline makes such
 * copies of the definitions a write saves, and those it needs the history of anyway.
 */

export type { SqlDatabase } from './actor-db/rows.ts'

type Kept = { rev: number; updatedAt: number; def: ComponentDef }

/** The most rendered HTML kept of frames a write looked into, in characters, all told: the
 *  frames that hold a canvas's mains are few and can be large. The least lately used goes. */
export const RENDERED_FRAMES_CHARS = 16_000_000

export class ActorDefinitions {
  private readonly kept = new Map<string, Kept>()
  private changes = 0
  /* frames rendered from the definitions held now: emptied whenever they are found changed */
  private readonly frames = new Map<string, { updatedAt: number; read: StoredRead }>()
  private framesChars = 0

  private readonly db: SqlDatabase

  constructor(db: SqlDatabase) {
    this.db = db
  }

  /**
   * Every definition the canvas has, deleted ones too, in the order they were made
   * (`createdAt`, then id): the same from read to read, whatever order their rows are in.
   * Nothing the engine renders depends on the order: a reference is resolved by what the
   * definitions say (`findComponent`, shared/components.ts), so the server's memory and
   * these rows give one answer however each lists them.
   */
  read(): ComponentDef[] {
    const held = componentVersions(this.db)
    const missing = held.filter((row) => {
      const kept = this.kept.get(row.id)
      return !kept || kept.rev !== row.rev || kept.updatedAt !== row.updatedAt
    })
    for (const row of componentDefinitions(
      this.db,
      missing.map((entry) => entry.id),
    ))
      this.kept.set(row.id, { rev: row.rev, updatedAt: row.updatedAt, def: this.definition(row) })
    const ids = new Set(held.map((row) => row.id))
    let gone = 0
    for (const id of this.kept.keys()) if (!ids.has(id) && this.kept.delete(id)) gone++
    if (missing.length || gone) this.changed()
    return held
      .flatMap((row) => this.kept.get(row.id)?.def ?? [])
      .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  }

  /**
   * A number that moves whenever a read finds the canvas's definitions other than they
   * were held. The same number means the same definition objects.
   */
  revision(): number {
    return this.changes
  }

  /** A write of this component landed: what is held of it is read again. */
  forget(id: string) {
    if (this.kept.delete(id)) this.changed()
  }

  forgetAll() {
    this.kept.clear()
    this.changed()
  }

  /**
   * A frame as rendered from the definitions held now, when it was rendered at this
   * version of its row: for a write that looks into a frame it does not write (where is
   * this component's main?), which most writes on a canvas ask of the same large frame.
   * Kept here, with the definitions, so that a render never outlives the definitions it
   * was made from: whenever they are found changed, every render goes. Whoever writes a
   * frame says so (`forgetFrames`).
   */
  renderedFrame(frameId: string, updatedAt: number): StoredRead | undefined {
    const kept = this.frames.get(frameId)
    if (!kept || kept.updatedAt !== updatedAt) return undefined
    /* most lately used last */
    this.frames.delete(frameId)
    this.frames.set(frameId, kept)
    return kept.read
  }

  /** Keep a frame as it was read from the definitions held now, whole: what was rendered and
   *  what the read said of it (references it lost), so the next write is told the same.
   *  `at` is the revision the definitions were at when it was read: one read from
   *  definitions since changed is not kept, and neither is a read that failed. */
  keepRenderedFrame(frameId: string, updatedAt: number, read: StoredRead, at: number) {
    if (at !== this.changes || read.failure !== undefined || read.html.length > RENDERED_FRAMES_CHARS) return
    this.dropFrame(frameId)
    this.frames.set(frameId, { updatedAt, read })
    this.framesChars += read.html.length
    for (const oldest of this.frames.keys()) {
      if (this.framesChars <= RENDERED_FRAMES_CHARS) break
      this.dropFrame(oldest)
    }
  }

  /** A frame was written, or all of them may have been. */
  forgetFrames() {
    this.frames.clear()
    this.framesChars = 0
  }

  private dropFrame(frameId: string) {
    this.framesChars -= this.frames.get(frameId)?.read.html.length ?? 0
    this.frames.delete(frameId)
  }

  private changed() {
    this.changes++
    this.forgetFrames()
  }

  /** A row as the engine's definition, its `history` read when first asked for. */
  private definition(row: { id: string; def: string }): ComponentDef {
    const def = JSON.parse(row.def) as ComponentDef
    const read = () => this.revisions(row.id)
    Object.defineProperty(def, 'history', {
      enumerable: true,
      configurable: true,
      get() {
        const history = read()
        Object.defineProperty(def, 'history', { value: history, enumerable: true, configurable: true, writable: true })
        return history
      },
    })
    return def
  }

  /** A component's newest kept revisions, oldest first: as many as a definition carries. */
  private revisions(componentId: string): ComponentSnapshot[] {
    return keptSnapshots(this.db, componentId, MAX_COMPONENT_HISTORY).map(
      (snapshot) => JSON.parse(snapshot) as ComponentSnapshot,
    )
  }
}
