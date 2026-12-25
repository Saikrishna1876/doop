import type { ComponentDef } from '../shared/components.ts'
import type { DesignToken } from '../shared/designTokens.ts'
import type { FrameMap } from '../shared/frameMap.ts'
import type { Canvas, FrameVersion } from '../shared/types.ts'
import { actorBackend } from './actorBackend.ts'
import { isActorCanvas } from './actorCanvasRegistry.ts'
import type { Db } from './db/index.ts'
import type { FrameWriter } from './db/writes/frameQueue.ts'
import { postgresBackend } from './postgresBackend.ts'

/**
 * Where a canvas's design (its frames' HTML, its components and its tokens) is kept: in Postgres
 * (server/postgresBackend.ts), or in an actor of its own (server/actorBackend.ts). Neither is
 * legacy: Postgres is what self-hosting runs on, actors are for the hosted app.
 *
 * Server code asks the canvas's backend to do something and never which one it has. What is the
 * same for both stays with the caller: the canvas's row, a frame's other fields, its versions,
 * pages, comments and history are in Postgres for every canvas (server/db/persist.ts).
 *
 * It covers saving, copying and deleting. Loading, closing and the write commands still look at the
 * kind of canvas themselves (server/store.ts, server/canvasWrites.ts). persist.ts calls the backends
 * and the store calls persist.ts, so a backend imports neither.
 */
export interface CanvasBackend {
  /** Write a frame's row and what is filed with it (the components it uses, the assets it shows),
   *  once what the row refers to is stored. */
  writeFrameRow: FrameWriter
  /** The HTML to file a frame's earlier version as, once what it refers to is stored. `map` is the
   *  frame's when the version was replaced, `standing` when it was of that HTML and not of an
   *  earlier one. */
  versionAtRest(version: FrameVersion, map?: FrameMap, standing?: boolean): Promise<string>

  /** Memory's change of a component or token is committed: store it, if that did not. `historyWhole`:
   *  the definition's history holds every revision stored (server/db/writes/componentRows.ts). */
  saveComponent(canvasId: string, def: ComponentDef, historyWhole: boolean): void
  deleteComponent(canvasId: string, id: string): void
  saveToken(canvasId: string, token: DesignToken): void
  deleteToken(canvasId: string, name: string): void

  /** The canvas's pages, owner or workspace may have changed: whatever works from them is told. */
  noteSettings(canvas: Canvas): void
  /** Store a copied canvas whole, rows included, or leave nothing of it and reject. Answers the
   *  revision the copy is at, from a backend that counts them. */
  saveCopy(canvas: Canvas): Promise<{ revision: number } | undefined>

  /** Leave a durable note, with the canvas's row being deleted by `writer`, of what `deleteDesign`
   *  has still to do: finished at boot if this process ends first. */
  noteDeletion(writer: Pick<Db, 'insert'>, canvasId: string): Promise<unknown>
  /** The canvas is deleted: drop what this backend keeps of it outside the rows, which go with the
   *  rest of the canvas's. Answers the ids of the frames it kept there. */
  deleteDesign(canvasId: string): readonly string[]
}

/**
 * The backend that takes this canvas's writes now.
 *
 * A canvas made on an actor is that actor's once the operation that makes it commits, and Postgres's
 * until then: undone, it was never anything else, and its actor heard nothing. `Canvas.frameStore`
 * says 'actor' from the start, so the two differ for that long, and a design write to the canvas is
 * refused meanwhile (`runCanvasWrite`, server/canvasWrites.ts).
 */
export function backendOf(canvasId: string): CanvasBackend {
  return isActorCanvas(canvasId) ? actorBackend : postgresBackend
}

/** The backend a canvas is made for, by the `frame_store` of the canvas or its row: for one
 *  `backendOf` cannot know, a copy not stored yet or a canvas this process never read. */
export function backendNamed(frameStore: string | null | undefined): CanvasBackend {
  return frameStore === 'actor' ? actorBackend : postgresBackend
}
