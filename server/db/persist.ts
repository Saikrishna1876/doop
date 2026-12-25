import { awaited, swallow, stopRetryDelays, writeCounts, waitForWrites } from './writes/lifecycle.ts'
import { componentCount, componentWritePending, pendingComponentWrites } from './writes/componentQueue.ts'
import { forgetRevisionsFiled, noteStored } from './writes/componentRows.ts'
import { canvasColumns, holdFolder, insertColumns } from './writes/canvasRow.ts'
import {
  queueRowWrite,
  pendingRowWrites,
  inRowOrder,
  rowCanvas,
  hasRowWrites,
  lostRowIds,
  pendingRow,
  markRowSaved,
} from './writes/rowQueue.ts'
import {
  queueVersionWrite,
  pendingVersionWrites,
  versionCanvas,
  versionCount,
  hasVersionWrites,
} from './writes/versionQueue.ts'
import { createFrameQueue } from './writes/frameQueue.ts'
import { syncAssetRefs } from './writes/frameRow.ts'
export { writeFailureCounts } from './writes/lifecycle.ts'
export { componentWritePending, pendingComponentWrites } from './writes/componentQueue.ts'
export { forgetRevisionsFiled, readComponentRevisions } from './writes/componentRows.ts'
export { viewAssetsThrough } from './writes/frameRow.ts'
export { restFramesThrough } from './writes/restingHtml.ts'
import { parseCardScope } from '../../shared/cardScope.ts'
import fs from 'node:fs'
import path from 'node:path'
import { nanoid } from 'nanoid'
import { and, desc, eq, getTableColumns, inArray, isNotNull, isNull, ne, notExists, notInArray, sql } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { db, type Db } from './index.ts'
import { pendingActorRevoke } from '../accessReads.ts'
import { fileActorOutline } from '../actorBackend.ts'
import {
  actorCanvasOf,
  loadActorFrameOneHtml,
  noteActorCanvases,
  openActorCanvas,
  readActorFrames,
} from '../actorFrames.ts'
import { backendNamed, backendOf } from '../canvasBackend.ts'
import { frameRow } from './contentRows.ts'
import * as t from './schema.ts'
import { extractAssetIds } from '../assets.ts'
import { AGENT_ROLES, isJobWorker, roleByAgentName } from '../../shared/agents.ts'
import { isCommunityCategory } from '../../shared/types.ts'
import { storedLinkAccess, type CanvasRole, type LinkAccess } from '../../shared/canvasRole.ts'
import type { ComponentDef, LibraryComponent } from '../../shared/components.ts'
import type { DesignToken, TokenType } from '../../shared/designTokens.ts'
import { parseRunnerPick } from '../../shared/agentRunner.ts'
import { byStack } from '../../shared/frameStack.ts'
import { normalizeFrameFields } from '../../shared/frameFields.ts'
import { htmlLoaded, unloadHtml } from '../frameHtml.ts'
import type { FrameMap } from '../../shared/frameMap.ts'
import type {
  ActivityItem,
  ActorKind,
  AgentTask,
  Canvas,
  DesignDecision,
  ElementComment,
  Frame,
  FrameVersion,
  FrameVersionInfo,
  GuidelineDoc,
  MemoryProposal,
  RepoCardKind,
  RepoCardPayload,
  TaskFeedback,
} from '../../shared/types.ts'

/**
 * Write-through persistence: the in-memory maps stay the source of truth and
 * the hot path; every committed mutation is mirrored here asynchronously.
 * Nothing on the live path (presence, cursors, reveal ticks) awaits the DB.
 */

/** The canvas's pages, owner or workspace may have changed: its backend may work from them. */
export function noteActorSettings(c: Canvas) {
  backendOf(c.id).noteSettings(c)
}

/** The canvas's content columns; its row is made with every column the first time. */
export function saveCanvas(c: Canvas) {
  noteActorSettings(c)
  /* the row as committed now: a later operation may change the canvas and be undone before a
     queued or retried write runs */
  const row = insertColumns(c)
  const set = canvasColumns(c)
  queueRowWrite(t.canvases, c.id, c.id, () =>
    db.insert(t.canvases).values(row).onConflictDoUpdate({ target: t.canvases.id, set }),
  )
}

/** A change of who may open a canvas: the columns named, as they are to be. */
export interface CanvasAccessChange {
  ownerId?: string
  linkAccess?: LinkAccess
  workspaceId?: string | null
  folderId?: string | null
  /** take it out of the Community gallery too */
  unlist?: true
}

/** Write a change of the canvas's access (its owner, share link, workspace or folder) now, and
 *  only the columns it names: awaited by the store before memory changes (server/accessReads.ts
 *  `accessWrite`). A canvas with no row fails, so the change is refused rather than lost.
 *
 *  The workspace the canvas ends up in is read under a share lock, so a change of its link-sharing
 *  policy (server/workspaces.ts) waits for this write or this one for it: a link is never opened in
 *  a workspace that has stopped sharing (that fails), and a canvas moved into one loses its open
 *  link (`linkClosed`) and its gallery listing (`unlisted`) in the same write. */
export async function writeCanvasAccess(
  canvasId: string,
  change: CanvasAccessChange,
): Promise<{ linkClosed: boolean; unlisted: boolean; token: string | null }> {
  return db.transaction(async (tx) => {
    /* rows are locked workspace, folder, canvas: the order a workspace's sharing policy takes
       its row and its canvases' in (server/workspaces.ts `setLinkSharing`), so the two never
       wait on each other. Which workspace is read first, without a lock */
    const [filed] = await tx
      .select({ workspaceId: t.canvases.workspaceId })
      .from(t.canvases)
      .where(eq(t.canvases.id, canvasId))
    if (!filed) throw new Error(`canvas ${canvasId} has no row`)
    const workspaceId = change.workspaceId !== undefined ? change.workspaceId : filed.workspaceId
    const [workspace] = workspaceId
      ? await tx
          .select({ linkSharing: t.workspaces.linkSharing })
          .from(t.workspaces)
          .where(eq(t.workspaces.id, workspaceId))
          .for('share')
      : []
    /* a folder it is filed in is held too: one deleted meanwhile takes no canvas
       (server/folders.ts `deleteFolder` takes the same row) */
    if (change.folderId) await holdFolder(tx, change.folderId)
    const [row] = await tx
      .select({ workspaceId: t.canvases.workspaceId, linkAccess: t.canvases.linkAccess })
      .from(t.canvases)
      .where(eq(t.canvases.id, canvasId))
      .for('update')
    if (!row) throw new Error(`canvas ${canvasId} has no row`)
    /* moved between the two reads: the policy read above is another workspace's */
    if (change.workspaceId === undefined && row.workspaceId !== filed.workspaceId)
      throw new Error(`canvas ${canvasId} changed workspace while its access was written`)
    const { linkAccess, unlist, ...rest } = change
    const stored = linkAccess !== undefined ? (storedLinkAccess(linkAccess) ?? null) : row.linkAccess
    const closed = workspace?.linkSharing === 'off'
    if (closed && linkAccess !== undefined && stored) throw new Error(`workspace ${workspaceId} does not share links`)
    const linkClosed = closed && !!stored
    const set = {
      ...rest,
      pendingActorRevoke: pendingActorRevoke(),
      ...(linkAccess !== undefined || linkClosed ? { linkAccess: linkClosed ? null : stored } : {}),
      ...(unlist || closed ? { publishedAt: null, description: null, category: null } : {}),
    }
    const [updated] = await tx
      .update(t.canvases)
      .set(set)
      .where(eq(t.canvases.id, canvasId))
      .returning({ token: t.canvases.pendingActorRevoke })
    return { linkClosed, unlisted: !!unlist || closed, token: updated!.token }
  })
}

/** Give an unowned canvas its owner, now, only while its row has none: false when another claim
 *  (or a change made in the database) got there first. */
export async function claimCanvasRow(canvasId: string, ownerId: string): Promise<boolean> {
  const rows = await db
    .update(t.canvases)
    .set({ ownerId })
    .where(and(eq(t.canvases.id, canvasId), isNull(t.canvases.ownerId)))
    .returning({ id: t.canvases.id })
  return rows.length > 0
}

/** Make a new canvas's row now, with every column: awaited before the canvas is handed out, so
 *  every canvas a request can see has a row to decide its access from. */
export function insertCanvas(c: Canvas): Promise<unknown> {
  noteActorSettings(c)
  const row = insertColumns(c)
  return awaited(inRowOrder(t.canvases, c.id, c.id, () => insertCanvasRow(row)))
}

/* a canvas made in a folder holds the folder's row as a move into it does (`writeCanvasAccess`),
   so one deleted since the request checked it takes no canvas */
function insertCanvasRow(row: ReturnType<typeof insertColumns>): Promise<unknown> {
  const { folderId } = row
  if (!folderId) return db.insert(t.canvases).values(row)
  return db.transaction(async (tx) => {
    await holdFolder(tx, folderId)
    await tx.insert(t.canvases).values(row)
  })
}

/** List a canvas in the Community gallery or describe it again (keeping its first listing date),
 *  or take it out (null), now: the listing columns only, awaited by the store before memory
 *  changes (server/accessReads.ts `accessWrite`). Returns when it was first listed. A canvas with
 *  no row fails. A listing in a workspace that has stopped sharing beyond the team fails too: the
 *  workspace's policy is read under a share lock taken before the canvas's row lock, the order
 *  closing a workspace's sharing takes them in (server/workspaces.ts `setLinkSharing`), so the two
 *  wait for each other rather than deadlock; a canvas moved meanwhile fails. */
export async function writeCanvasListing(
  canvasId: string,
  listing: { description: string | null; category: string } | null,
): Promise<number | null> {
  return db.transaction(async (tx) => {
    const [filed] = await tx
      .select({ workspaceId: t.canvases.workspaceId })
      .from(t.canvases)
      .where(eq(t.canvases.id, canvasId))
    if (!filed) throw new Error(`canvas ${canvasId} has no row`)
    if (listing && filed.workspaceId) {
      const [workspace] = await tx
        .select({ linkSharing: t.workspaces.linkSharing })
        .from(t.workspaces)
        .where(eq(t.workspaces.id, filed.workspaceId))
        .for('share')
      if (workspace?.linkSharing === 'off')
        throw new Error(`workspace ${filed.workspaceId} does not share beyond the team`)
    }
    const [row] = await tx
      .select({ workspaceId: t.canvases.workspaceId, publishedAt: t.canvases.publishedAt })
      .from(t.canvases)
      .where(eq(t.canvases.id, canvasId))
      .for('update')
    if (!row) throw new Error(`canvas ${canvasId} has no row`)
    if (listing && row.workspaceId !== filed.workspaceId) throw new Error(`canvas ${canvasId} moved while listed`)
    const publishedAt = listing ? (row.publishedAt ?? Date.now()) : null
    await tx
      .update(t.canvases)
      .set({ publishedAt, description: listing?.description ?? null, category: listing?.category ?? null })
      .where(eq(t.canvases.id, canvasId))
    return publishedAt
  })
}

/** Delete a canvas's row and its invites now, after the row's queued saves: what deleting a canvas
 *  awaits before it answers, so nobody keeps access to it. The rest of what it held goes with
 *  `deleteCanvas`. */
export async function deleteCanvasRow(canvasId: string): Promise<void> {
  await pendingRowWrites(canvasId, t.canvases)
  await db.transaction(async (tx) => {
    await tx.delete(t.canvasMembers).where(eq(t.canvasMembers.canvasId, canvasId))
    await tx.delete(t.canvases).where(eq(t.canvases.id, canvasId))
  })
}

/** Persist a newly duplicated canvas as one unit. Unlike ordinary live edits,
 * duplication must not report success until every copied row is durable. Answers the revision
 * the copy is at, from a backend that counts them. */
export function saveCanvasCopy(c: Canvas): Promise<{ revision: number } | undefined> {
  return awaited(backendNamed(c.frameStore).saveCopy(c))
}

/** An invite's role: null stands for edit. */
function storedMemberRole(role: CanvasRole): string | null {
  return role === 'edit' ? null : role
}

/* An invite is written now, and the store awaits it before memory changes, like every access
   change (server/accessReads.ts `accessWrite`). */

export async function saveMember(
  canvasId: string,
  userId: string,
  addedBy: string,
  addedAt: number,
  role: CanvasRole,
): Promise<void> {
  await db
    .insert(t.canvasMembers)
    .values({ canvasId, userId, role: storedMemberRole(role), addedBy, addedAt })
    .onConflictDoNothing()
}

export async function saveMemberRole(canvasId: string, userId: string, role: CanvasRole): Promise<void> {
  await db
    .update(t.canvasMembers)
    .set({ role: storedMemberRole(role) })
    .where(and(eq(t.canvasMembers.canvasId, canvasId), eq(t.canvasMembers.userId, userId)))
}

export async function deleteMember(canvasId: string, userId: string): Promise<void> {
  await db
    .delete(t.canvasMembers)
    .where(and(eq(t.canvasMembers.canvasId, canvasId), eq(t.canvasMembers.userId, userId)))
}

/** Account deletion: the canvases only this person can reach, as the rows say: they own it, it is
 *  in no workspace and nobody else is invited. */
export async function readCanvasesOnlyFor(userId: string): Promise<string[]> {
  const othersInvited = db
    .select({ canvasId: t.canvasMembers.canvasId })
    .from(t.canvasMembers)
    .where(and(eq(t.canvasMembers.canvasId, t.canvases.id), ne(t.canvasMembers.userId, userId)))
  const rows = await db
    .select({ id: t.canvases.id })
    .from(t.canvases)
    .where(and(eq(t.canvases.ownerId, userId), isNull(t.canvases.workspaceId), notExists(othersInvited)))
  return rows.map((row) => row.id)
}

/** Account deletion: delete the canvas's row and invites, only while it is still theirs alone (as
 *  `readCanvasesOnlyFor` found it): a move into a workspace or an invite made meanwhile keeps it.
 *  Undefined when it kept it; `onActor` when the row kept its frames or content on its actor, whose
 *  cleanup is noted in the same transaction (finished by `deleteCanvas`, or by the next boot). */
export async function deleteCanvasRowOnlyFor(
  canvasId: string,
  userId: string,
): Promise<{ onActor: boolean } | undefined> {
  await pendingRowWrites(canvasId, t.canvases)
  return db.transaction(async (tx) => {
    const othersInvited = tx
      .select({ canvasId: t.canvasMembers.canvasId })
      .from(t.canvasMembers)
      .where(and(eq(t.canvasMembers.canvasId, t.canvases.id), ne(t.canvasMembers.userId, userId)))
    const deleted = await tx
      .delete(t.canvases)
      .where(
        and(
          eq(t.canvases.id, canvasId),
          eq(t.canvases.ownerId, userId),
          isNull(t.canvases.workspaceId),
          notExists(othersInvited),
        ),
      )
      .returning({ frameStore: t.canvases.frameStore })
    const [row] = deleted
    if (!row) return undefined
    await tx.delete(t.canvasMembers).where(eq(t.canvasMembers.canvasId, canvasId))
    await backendNamed(row.frameStore).noteDeletion(tx, canvasId)
    return { onActor: row.frameStore === 'actor' }
  })
}

/** Account deletion: take the person off every canvas they are invited to. Returns those canvases. */
export async function deleteMemberships(userId: string): Promise<string[]> {
  const rows = await db
    .delete(t.canvasMembers)
    .where(eq(t.canvasMembers.userId, userId))
    .returning({ canvasId: t.canvasMembers.canvasId })
  return rows.map((row) => row.canvasId)
}

/** `historyWhole`: the definition's history holds every revision the table keeps (its canvas's
 *  revisions were read, or it has none); false files what it carries and leaves the rest. */
export function saveComponent(canvasId: string, def: ComponentDef, historyWhole: boolean) {
  backendOf(canvasId).saveComponent(canvasId, def, historyWhole)
}

export function deleteComponent(canvasId: string, id: string) {
  backendOf(canvasId).deleteComponent(canvasId, id)
}

export function saveLibraryComponent(snapshot: LibraryComponent) {
  const row = { ...snapshot, code: snapshot.code ?? null, nested: snapshot.nested ?? null }
  const { canvasId: _canvasId, id: _id, ...set } = row
  queueRowWrite(t.libraryComponents, `${row.canvasId}\0${row.id}`, row.canvasId, () =>
    db
      .insert(t.libraryComponents)
      .values(row)
      .onConflictDoUpdate({ target: [t.libraryComponents.canvasId, t.libraryComponents.id], set }),
  )
}

export function deleteLibraryComponent(canvasId: string, id: string) {
  queueRowWrite(t.libraryComponents, `${canvasId}\0${id}`, canvasId, () =>
    db
      .delete(t.libraryComponents)
      .where(and(eq(t.libraryComponents.canvasId, canvasId), eq(t.libraryComponents.id, id))),
  )
}

export async function loadLibraryComponents(): Promise<LibraryComponent[]> {
  const rows = await db.select().from(t.libraryComponents).orderBy(t.libraryComponents.name)
  return rows.map(({ code, nested, ...row }) => ({ ...row, ...(code ? { code } : {}), ...(nested ? { nested } : {}) }))
}

export function saveGuideline(canvasId: string, doc: GuidelineDoc) {
  const row = {
    canvasId,
    name: doc.name,
    markdown: doc.markdown,
    title: doc.title ?? null,
    updatedAt: doc.updatedAt,
    updatedBy: doc.updatedBy,
    x: doc.x ?? null,
    y: doc.y ?? null,
  }
  queueRowWrite(t.guidelines, `${canvasId}\0${doc.name}`, canvasId, () =>
    db
      .insert(t.guidelines)
      .values(row)
      .onConflictDoUpdate({
        target: [t.guidelines.canvasId, t.guidelines.name],
        set: {
          markdown: row.markdown,
          title: row.title,
          updatedAt: row.updatedAt,
          updatedBy: row.updatedBy,
          x: row.x,
          y: row.y,
        },
      }),
  )
}

export function deleteGuideline(canvasId: string, name: string) {
  queueRowWrite(t.guidelines, `${canvasId}\0${name}`, canvasId, () =>
    db.delete(t.guidelines).where(and(eq(t.guidelines.canvasId, canvasId), eq(t.guidelines.name, name))),
  )
}

export function saveToken(canvasId: string, token: DesignToken) {
  backendOf(canvasId).saveToken(canvasId, token)
}

export function deleteToken(canvasId: string, name: string) {
  backendOf(canvasId).deleteToken(canvasId, name)
}

/* Append-only doc history: a snapshot per save, '' marks a deletion. */
const MAX_GUIDELINE_VERSIONS = 50

export function saveGuidelineVersion(canvasId: string, name: string, markdown: string, by: string, at: number) {
  /* one id for every try, so a retry after a failed trim does not file the snapshot twice */
  const version = { id: nanoid(10), canvasId, name, markdown, savedAt: at, savedBy: by }
  queueRowWrite(t.guidelineVersions, `${canvasId}\0${name}`, canvasId, () => appendGuidelineVersion(version))
}

async function appendGuidelineVersion(version: typeof t.guidelineVersions.$inferInsert) {
  const { canvasId, name } = version
  await db.insert(t.guidelineVersions).values(version).onConflictDoNothing()
  const excess = await db
    .select({ id: t.guidelineVersions.id })
    .from(t.guidelineVersions)
    .where(and(eq(t.guidelineVersions.canvasId, canvasId), eq(t.guidelineVersions.name, name)))
    .orderBy(desc(t.guidelineVersions.savedAt))
    .offset(MAX_GUIDELINE_VERSIONS)
  if (excess.length) {
    await db.delete(t.guidelineVersions).where(
      inArray(
        t.guidelineVersions.id,
        excess.map((e) => e.id),
      ),
    )
  }
}

/** Newest first. Cold path — read straight from the database on demand. */
export function listGuidelineVersions(canvasId: string, name: string) {
  return db
    .select()
    .from(t.guidelineVersions)
    .where(and(eq(t.guidelineVersions.canvasId, canvasId), eq(t.guidelineVersions.name, name)))
    .orderBy(desc(t.guidelineVersions.savedAt))
}

/* A summary or distillation can enqueue another upsert while a delete is waiting on the
 *  database. Check at execution time, in row order. Keep no reference to a deleted decision. */
const deletedDecisions = new WeakSet<DesignDecision>()

export function saveDecision(canvasId: string, d: DesignDecision) {
  const row = {
    id: d.id,
    canvasId,
    text: d.text,
    summary: d.summary ?? null,
    source: d.source,
    frameId: d.frameId ?? null,
    fromName: d.from,
    agentName: d.agentName ?? null,
    at: d.at,
    distilledAt: d.distilledAt ?? null,
  }
  queueRowWrite(t.decisions, row.id, canvasId, async () => {
    if (deletedDecisions.has(d)) return
    await db
      .insert(t.decisions)
      .values(row)
      .onConflictDoUpdate({ target: t.decisions.id, set: { summary: row.summary, distilledAt: row.distilledAt } })
  })
}

/** Acknowledge only a durable deletion, ordered after any earlier saves of this decision. */
export function deleteDecision(canvasId: string, decision: DesignDecision): Promise<void> {
  const { id } = decision
  return awaited(
    inRowOrder(t.decisions, id, canvasId, async () => {
      await db.delete(t.decisions).where(and(eq(t.decisions.canvasId, canvasId), eq(t.decisions.id, id)))
      deletedDecisions.add(decision)
      markRowSaved(t.decisions, id)
    }),
  )
}

export function saveProposal(canvasId: string, p: MemoryProposal) {
  const row = {
    id: p.id,
    canvasId,
    guideName: p.guideName,
    guideTitle: p.guideTitle ?? null,
    rule: p.rule,
    rationale: p.rationale,
    basedOn: p.basedOn.join(','),
    at: p.at,
    status: p.status,
    resolvedBy: p.resolvedBy ?? null,
    resolvedAt: p.resolvedAt ?? null,
  }
  queueRowWrite(t.memoryProposals, row.id, canvasId, () =>
    db
      .insert(t.memoryProposals)
      .values(row)
      .onConflictDoUpdate({
        target: t.memoryProposals.id,
        set: { status: row.status, resolvedBy: row.resolvedBy, resolvedAt: row.resolvedAt },
      }),
  )
}

/** Persist a duplicated page as one unit: the canvas's new page list and
 * every copied frame land together or not at all, so a copy is never half
 * there after a crash. Like saveCanvasCopy, success means durable. */
export function savePageCopy(c: Canvas, frames: Frame[]): Promise<void> {
  return awaited(copyPage(c, frames))
}

/* in the canvas row's order (it writes the row): an older queued save, a retry included, must
   not land over the copy's page list, nor the copy over a newer save */
function copyPage(c: Canvas, frames: Frame[]): Promise<void> {
  /* never a canvas on an actor: its actor copies the frames (server/actorHostCommands.ts) */
  return inRowOrder(t.canvases, c.id, c.id, () => writePageCopy(c, frames))
}

async function writePageCopy(c: Canvas, frames: Frame[]): Promise<void> {
  await db.transaction(async (tx) => {
    await tx.update(t.canvases).set(canvasColumns(c)).where(eq(t.canvases.id, c.id))
    if (!frames.length) return
    await tx.insert(t.frames).values(frames.map((frame) => frameRow(frame, frame.html)))
    const refs = frames.flatMap((frame) =>
      [...extractAssetIds(frame.html)].map((assetId) => ({ assetId, frameId: frame.id })),
    )
    if (refs.length) await tx.insert(t.assetRefs).values(refs)
  })
}

const frameQueue = createFrameQueue((frame, mustLand, saves) =>
  backendOf(frame.canvasId).writeFrameRow(frame, mustLand, saves),
)
export const { saveFrameNow, frameWritePending, frameWriteBusy, retryFrameWrite } = frameQueue

/** Save the frame's row, and its HTML where that is kept here. `immediate` skips the debounce. */
export function saveFrame(f: Frame, immediate = false) {
  frameQueue.queueFrameRow(f, immediate)
}

/** Move a frame to another page without touching its html, for a frame
 *  whose canvas is not loaded (store.init's repair of an orphaned frame). */
export function saveFramePage(frameId: string, pageId: string) {
  /* not retried: the frame's own saves are not in the row queue, so a retry could land over a
     later move of it. A repair that failed runs again at the next boot. */
  swallow(writeFramePage(frameId, pageId))
}

async function writeFramePage(frameId: string, pageId: string) {
  await db.update(t.frames).set({ pageId }).where(eq(t.frames.id, frameId))
}

/** canvas-actors: store.load of a canvas on an actor. Its frames as the actor
 *  holds them (the authority), the actor followed from now on, and the rows
 *  here brought in line with them (`aligned` false when that write failed).
 *  `known` is what the store held. */
export async function openActorFrames(
  canvasId: string,
  known: readonly Frame[],
  wanted: ReadonlySet<string>,
  metadataOnly = false,
): Promise<{ frames: Frame[]; held: string[]; aligned: boolean }> {
  // A crash can separate a metadata-only row repair from its background
  // asset read. Force those versions through reconciliation again on open.
  const pending = await db
    .select({ id: t.frames.id })
    .from(t.frames)
    .where(and(eq(t.frames.canvasId, canvasId), eq(t.frames.assetRefsPending, true)))
  const versions = new Map(known.map((frame) => [frame.id, frame.updatedAt]))
  for (const { id } of pending) versions.delete(id)
  /* besides the frames asked for: any the rows lack or hold at another version,
     so the store's metadata (page, box, name) is the actor's for every frame */
  const { frames, held } = await openActorCanvas(
    canvasId,
    (entry) => wanted.has(entry.id) || versions.get(entry.id) !== entry.updatedAt,
    metadataOnly,
  )
  const aligned = await alignActorFrameRows(
    canvasId,
    frames,
    known.map((frame) => ({ id: frame.id, updatedAt: versions.get(frame.id) ?? -1 })),
    held,
  )
  return { frames, held, aligned }
}

/** canvas-actors: a later page load of a canvas whose actor is open. */
export function readActorFrameHtml(canvasId: string, frameIds: readonly string[]): Promise<Frame[]> {
  return readActorFrames(canvasId, frameIds)
}

/** ids per query when frame html is read by id */
const HTML_READ_BATCH = 200

/** The html of these frames, for store.loadPages; a frame with no row is left out. */
export async function loadFrameHtml(frameIds: readonly string[]): Promise<Map<string, string>> {
  const html = new Map<string, string>()
  for (let at = 0; at < frameIds.length; at += HTML_READ_BATCH) {
    const ids = frameIds.slice(at, at + HTML_READ_BATCH)
    const rows = await db
      .select({ id: t.frames.id, html: t.frames.html })
      .from(t.frames)
      .where(inArray(t.frames.id, ids))
    for (const row of rows) html.set(row.id, row.html)
  }
  return html
}

/** One frame's html, for a render of a frame whose canvas is not loaded. */
export async function loadOneFrameHtml(frameId: string): Promise<string | undefined> {
  const actorCanvas = actorCanvasOf(frameId)
  if (actorCanvas) return loadActorFrameOneHtml(actorCanvas, frameId)
  const [row] = await db.select({ html: t.frames.html }).from(t.frames).where(eq(t.frames.id, frameId))
  return row?.html
}

const frameMetaColumns = {
  id: t.frames.id,
  canvasId: t.frames.canvasId,
  pageId: t.frames.pageId,
  name: t.frames.name,
  x: t.frames.x,
  y: t.frames.y,
  width: t.frames.width,
  height: t.frames.height,
  heightMode: t.frames.heightMode,
  createdAt: t.frames.createdAt,
  updatedAt: t.frames.updatedAt,
  updatedBy: t.frames.updatedBy,
  demo: t.frames.demo,
  hidden: t.frames.hidden,
  locked: t.frames.locked,
  z: t.frames.z,
  rotation: t.frames.rotation,
  approval: t.frames.approval,
}

/* Frame design history: one row per burst boundary (see server/actions/versions.ts), newest
   kept to MAX_FRAME_VERSIONS per frame. Appends are fire-and-forget like every
   other write; reads happen only when someone opens the history. */
const MAX_FRAME_VERSIONS = 50

/** A version is stored like a frame's row: its instances as references, made when its turn
 *  to be written comes, once the canvas's queued component writes have landed (a reference
 *  needs its definition's row). A preview or a restore renders them from the components as
 *  they are then. `map` is the frame's when it was replaced, `standing` when it was of that
 *  HTML and not of an earlier one. */
export function saveFrameVersion(version: FrameVersion, map?: FrameMap, standing = false) {
  void queueVersionWrite(version.frameId, version.canvasId, async () => {
    const html = await backendOf(version.canvasId).versionAtRest(version, map, standing)
    await appendFrameVersion({ ...version, html })
  })
}

export async function appendFrameVersion(version: FrameVersion, writer: Pick<Db, 'select' | 'insert' | 'delete'> = db) {
  /* a burst that ended where it began (an edit typed and reverted) would
     snapshot the same state twice — the newest row already holds it. Size
     counts: the same document at another frame size is a state of its own */
  const [latest] = await writer
    .select({ html: t.frameVersions.html, width: t.frameVersions.width, height: t.frameVersions.height })
    .from(t.frameVersions)
    .where(eq(t.frameVersions.frameId, version.frameId))
    .orderBy(desc(t.frameVersions.savedAt))
    .limit(1)
  if (latest && latest.html === version.html && latest.width === version.width && latest.height === version.height)
    return
  await writer.insert(t.frameVersions).values({
    id: version.id,
    frameId: version.frameId,
    canvasId: version.canvasId,
    html: version.html,
    width: version.width,
    height: version.height,
    savedAt: version.savedAt,
    savedBy: version.savedBy,
    savedByKind: version.savedByKind ?? null,
  })
  const excess = await writer
    .select({ id: t.frameVersions.id })
    .from(t.frameVersions)
    .where(eq(t.frameVersions.frameId, version.frameId))
    .orderBy(desc(t.frameVersions.savedAt))
    .offset(MAX_FRAME_VERSIONS)
  if (excess.length) {
    await writer.delete(t.frameVersions).where(
      inArray(
        t.frameVersions.id,
        excess.map((e) => e.id),
      ),
    )
  }
}

function frameVersionKind(kind: string | null): ActorKind | undefined {
  return kind === 'user' || kind === 'agent' ? kind : undefined
}

/** Newest first, without the HTML — the list stays light however large the
 *  designs are; `getFrameVersion` fetches one in full. */
export async function listFrameVersions(frameId: string): Promise<FrameVersionInfo[]> {
  /* a replace files its version behind the response; the list that follows
     it must show it */
  await pendingVersionWrites((id) => id === frameId)
  const rows = await db
    .select({
      id: t.frameVersions.id,
      frameId: t.frameVersions.frameId,
      canvasId: t.frameVersions.canvasId,
      width: t.frameVersions.width,
      height: t.frameVersions.height,
      savedAt: t.frameVersions.savedAt,
      savedBy: t.frameVersions.savedBy,
      savedByKind: t.frameVersions.savedByKind,
      htmlBytes: sql<number>`length(${t.frameVersions.html})`,
    })
    .from(t.frameVersions)
    .where(eq(t.frameVersions.frameId, frameId))
    .orderBy(desc(t.frameVersions.savedAt))
  return rows.map((row) => ({
    id: row.id,
    frameId: row.frameId,
    canvasId: row.canvasId,
    width: row.width,
    height: row.height,
    savedAt: row.savedAt,
    savedBy: row.savedBy,
    savedByKind: frameVersionKind(row.savedByKind),
    htmlBytes: Number(row.htmlBytes),
  }))
}

/** One version in full; undefined when the id is unknown OR belongs to
 *  another frame, so a caller can never read across frames by id alone. */
export async function getFrameVersion(frameId: string, versionId: string): Promise<FrameVersion | undefined> {
  const [row] = await db
    .select()
    .from(t.frameVersions)
    .where(and(eq(t.frameVersions.id, versionId), eq(t.frameVersions.frameId, frameId)))
    .limit(1)
  if (!row) return undefined
  return {
    id: row.id,
    frameId: row.frameId,
    canvasId: row.canvasId,
    width: row.width,
    height: row.height,
    savedAt: row.savedAt,
    savedBy: row.savedBy,
    savedByKind: frameVersionKind(row.savedByKind),
    htmlBytes: row.html.length,
    html: row.html,
  }
}

/** canvas-actors: a frame's `asset_refs` and `component_refs` worked out from this HTML
 *  (server/actorRefs.ts, for a frame filed while its HTML was out of memory). Read there as a
 *  property of this module, which knip cannot follow.
 *  @public */
export async function writeAssetRefs(frame: Frame, html: string): Promise<void> {
  const { id, canvasId, updatedAt } = frame
  await awaited(fileActorOutline(frame, html, updatedAt))
  return awaited(
    db.transaction(async (tx) => {
      const [row] = await tx
        .select({ updatedAt: t.frames.updatedAt, pending: t.frames.assetRefsPending })
        .from(t.frames)
        .where(and(eq(t.frames.id, id), eq(t.frames.canvasId, canvasId)))
        .for('update')
      if (row && row.updatedAt > updatedAt) return
      await syncAssetRefs({ id, canvasId }, html, tx)
      if (row?.pending && row.updatedAt === updatedAt)
        await tx.update(t.frames).set({ assetRefsPending: null }).where(eq(t.frames.id, id))
    }),
  )
}

/** A frame rendered again in memory with no write of it (a component it uses changed its
 *  markup, store.rerenderFrame): the assets it shows may have changed with the component. */
export function refreshAssetRefs(frame: Frame) {
  /* not retried: a frame's saves write its refs outside the row queue, and a late retry could
     put back older ones. The frame's next save puts a failed one right. */
  swallow(syncAssetRefs(frame, frame.html))
}

/** Saves of these frames still waiting their turn are not made: their canvas is deleted, and a
 *  row written after that would be of no canvas. */
export function dropFrameSaves(frames: readonly Pick<Frame, 'id'>[]) {
  for (const { id } of frames) frameQueue.cancel(id)
}

/** `onActor`: what `deleteCanvasRowOnlyFor` answered, for a canvas this process never read. */
export function deleteCanvas(canvasId: string, onActor?: boolean) {
  const backend = onActor === undefined ? backendOf(canvasId) : backendNamed(onActor ? 'actor' : null)
  const kept = backend.deleteDesign(canvasId)
  /* a debounced row write must not put a frame of the deleted canvas back */
  for (const frameId of kept) frameQueue.cancel(frameId)
  /* by ID too: a canvas from before its frames had rows here has none for the purge below to find */
  if (kept.length) swallow(db.delete(t.assetRefs).where(inArray(t.assetRefs.frameId, kept)))
  /* a row write of the canvas still queued (a run's reply, then its completion) would
     otherwise put its row back after the delete: every delete waits for them */
  const written = pendingRowWrites(canvasId)
  const purge = (table: PgTable, write: () => Promise<unknown>) =>
    queueRowWrite(table, canvasId, undefined, async () => {
      await written
      await write()
    })
  /* refs must go before the frames rows the subquery reads */
  purge(t.frames, async () => {
    await db
      .delete(t.assetRefs)
      .where(
        inArray(
          t.assetRefs.frameId,
          db.select({ id: t.frames.id }).from(t.frames).where(eq(t.frames.canvasId, canvasId)),
        ),
      )
    await db.delete(t.frames).where(eq(t.frames.canvasId, canvasId))
  })
  purge(t.propertyEdits, () => db.delete(t.propertyEdits).where(eq(t.propertyEdits.canvasId, canvasId)))
  purge(t.tasks, () => db.delete(t.tasks).where(eq(t.tasks.canvasId, canvasId)))
  purge(t.feedback, () => db.delete(t.feedback).where(eq(t.feedback.canvasId, canvasId)))
  purge(t.comments, () => db.delete(t.comments).where(eq(t.comments.canvasId, canvasId)))
  purge(t.activity, () => db.delete(t.activity).where(eq(t.activity.canvasId, canvasId)))
  purge(t.guidelines, () => db.delete(t.guidelines).where(eq(t.guidelines.canvasId, canvasId)))
  purge(t.components, async () => {
    await pendingComponentWrites(canvasId)
    await db.delete(t.components).where(eq(t.components.canvasId, canvasId))
    await db.delete(t.componentRevisions).where(eq(t.componentRevisions.canvasId, canvasId))
    forgetRevisionsFiled(canvasId)
  })
  purge(t.storybookSources, () => db.delete(t.storybookSources).where(eq(t.storybookSources.canvasId, canvasId)))
  purge(t.libraryComponents, () => db.delete(t.libraryComponents).where(eq(t.libraryComponents.canvasId, canvasId)))
  purge(t.guidelineVersions, () => db.delete(t.guidelineVersions).where(eq(t.guidelineVersions.canvasId, canvasId)))
  purge(t.designTokens, () => db.delete(t.designTokens).where(eq(t.designTokens.canvasId, canvasId)))
  purge(t.frameVersions, async () => {
    await pendingVersionWrites((_, c) => c === canvasId)
    await db.delete(t.frameVersions).where(eq(t.frameVersions.canvasId, canvasId))
  })
  // Legacy pin snapshots stay private until their canvas is deleted.
  purge(t.memoryReferences, () => db.delete(t.memoryReferences).where(eq(t.memoryReferences.canvasId, canvasId)))
  purge(t.decisions, () => db.delete(t.decisions).where(eq(t.decisions.canvasId, canvasId)))
  purge(t.memoryProposals, () => db.delete(t.memoryProposals).where(eq(t.memoryProposals.canvasId, canvasId)))
  purge(t.canvasMembers, () => db.delete(t.canvasMembers).where(eq(t.canvasMembers.canvasId, canvasId)))
  purge(t.canvases, () => db.delete(t.canvases).where(eq(t.canvases.id, canvasId)))
}

/** Frame rows being deleted, or whose deletion failed (frame id -> its canvas): memory no longer
 *  holds a frame its table still does, so its canvas stays in memory (`canvasWritesPending`). */
const frameDeletes = new Map<string, string>()

export function deleteFrame(frameId: string, canvasId: string) {
  frameQueue.cancel(frameId)
  /* not retried: a frame's saves are not in the row queue, so a late retry could delete the row
     of a frame brought back since */
  frameDeletes.set(frameId, canvasId)
  swallow(
    db
      .delete(t.frames)
      .where(eq(t.frames.id, frameId))
      .then(() => {
        if (frameDeletes.get(frameId) === canvasId) frameDeletes.delete(frameId)
      }),
  )
  swallow(db.delete(t.assetRefs).where(eq(t.assetRefs.frameId, frameId)))
  void queueVersionWrite(frameId, versionCanvas(frameId) ?? '', () =>
    db.delete(t.frameVersions).where(eq(t.frameVersions.frameId, frameId)),
  )
}

/** The frame/element a prompt card was scoped to, or nothing when the row
 *  carries none or it no longer parses. */
function scopeField(scope: string | null): Pick<AgentTask, 'scope'> {
  if (!scope) return {}
  try {
    const parsed = parseCardScope(JSON.parse(scope))
    return parsed ? { scope: parsed } : {}
  } catch {
    return {}
  }
}

/** The connection a card was sent to, or nothing when the row carries none
 *  or it no longer parses (the card then runs on the Settings default). */
function runnerField(runner: string | null): Pick<AgentTask, 'runner'> {
  if (!runner) return {}
  try {
    const parsed = parseRunnerPick(JSON.parse(runner))
    return parsed ? { runner: parsed } : {}
  } catch {
    return {}
  }
}

/** A structured card's kind + payload, or nothing when the row is a prompt
 *  card or its payload no longer parses (the card then reads as a plain one). */
function repoCardFields(kind: string | null, payload: string | null): Pick<AgentTask, 'kind' | 'payload'> {
  if (!kind || !payload) return {}
  try {
    return { kind: kind as RepoCardKind, payload: JSON.parse(payload) as RepoCardPayload }
  } catch {
    return {}
  }
}

export function saveTask(canvasId: string, task: AgentTask) {
  const row = {
    id: task.id,
    canvasId,
    agentName: task.agentName,
    agentKey: task.agentKey ?? null,
    owner: task.owner ?? null,
    color: task.color,
    status: task.status,
    startedAt: task.startedAt,
    endedAt: task.endedAt ?? null,
    auto: task.auto ?? false,
    queuedBy: task.queuedBy ?? null,
    queuedByUserId: task.queuedByUserId ?? null,
    claimedAt: task.claimedAt ?? null,
    failedAt: task.failedAt ?? null,
    failureReason: task.failureReason ?? null,
    pipeline: task.pipeline?.join(',') ?? null,
    stage: task.stage ?? null,
    attachments: task.attachments?.join(',') ?? null,
    kind: task.kind ?? null,
    payload: task.payload ? JSON.stringify(task.payload) : null,
    scope: task.scope ? JSON.stringify(task.scope) : null,
    frameIds: task.frameIds?.join(',') ?? null,
    runner: task.runner ? JSON.stringify(task.runner) : null,
    reply: task.reply ?? null,
    ranOn: task.ranOn ?? null,
  }
  const write = () =>
    db
      .insert(t.tasks)
      .values(row)
      .onConflictDoUpdate({
        target: t.tasks.id,
        set: {
          endedAt: row.endedAt,
          auto: row.auto,
          status: row.status,
          agentName: row.agentName,
          agentKey: row.agentKey,
          color: row.color,
          claimedAt: row.claimedAt,
          failedAt: row.failedAt,
          failureReason: row.failureReason,
          pipeline: row.pipeline,
          stage: row.stage,
          /* a repo card handed from the person's own agent to the Doop Agent changes it */
          payload: row.payload,
          frameIds: row.frameIds,
          reply: row.reply,
          ranOn: row.ranOn,
        },
      })
  queueRowWrite(t.tasks, task.id, canvasId, write)
}

export function saveFeedback(fb: TaskFeedback) {
  const row = {
    id: fb.id,
    taskId: fb.taskId,
    canvasId: fb.canvasId,
    agentName: fb.agentName,
    targetAgent: fb.targetAgent ?? null,
    fromName: fb.from,
    fromUserId: fb.fromUserId ?? null,
    text: fb.text,
    at: fb.at,
    deliveredAt: fb.deliveredAt ?? null,
    claimedBy: fb.claimedBy ?? null,
    claimedByResident: fb.claimedByResident ?? null,
    completedAt: fb.completedAt ?? null,
    failedAt: fb.failedAt ?? null,
    failureReason: fb.failureReason ?? null,
    runner: fb.runner ? JSON.stringify(fb.runner) : null,
    reply: fb.reply ?? null,
    ranOn: fb.ranOn ?? null,
  }
  const write = () =>
    db
      .insert(t.feedback)
      .values(row)
      .onConflictDoUpdate({
        target: t.feedback.id,
        set: {
          deliveredAt: row.deliveredAt,
          claimedBy: row.claimedBy,
          claimedByResident: row.claimedByResident,
          completedAt: row.completedAt,
          failedAt: row.failedAt,
          failureReason: row.failureReason,
          reply: row.reply,
          ranOn: row.ranOn,
        },
      })
  queueRowWrite(t.feedback, fb.id, fb.canvasId, write)
}

/* Agent tasks and their feedback are read per canvas when it opens or is asked about (server/actions/taskLog.ts), never
   at boot. What a restart left half done is settled in the table first (settleInterruptedWork). */

function taskFromRow(row: typeof t.tasks.$inferSelect): AgentTask {
  return {
    id: row.id,
    agentName: row.agentName,
    ...(row.agentKey != null ? { agentKey: row.agentKey } : {}),
    ...(row.owner != null ? { owner: row.owner } : {}),
    color: row.color,
    status: row.status,
    startedAt: row.startedAt,
    ...(row.endedAt != null ? { endedAt: row.endedAt } : {}),
    ...(row.auto ? { auto: true } : {}),
    ...(row.queuedBy != null ? { queuedBy: row.queuedBy } : {}),
    ...(row.queuedByUserId != null ? { queuedByUserId: row.queuedByUserId } : {}),
    ...(row.claimedAt != null ? { claimedAt: row.claimedAt } : {}),
    ...(row.failedAt != null ? { failedAt: row.failedAt } : {}),
    ...(row.failureReason != null ? { failureReason: row.failureReason } : {}),
    ...(row.pipeline ? { pipeline: row.pipeline.split(',').filter(Boolean) } : {}),
    ...(row.stage != null ? { stage: row.stage } : {}),
    ...(row.attachments ? { attachments: row.attachments.split(',').filter(Boolean) } : {}),
    ...repoCardFields(row.kind, row.payload),
    ...scopeField(row.scope),
    ...(row.frameIds ? { frameIds: row.frameIds.split(',').filter(Boolean) } : {}),
    ...runnerField(row.runner),
    ...(row.reply != null ? { reply: row.reply } : {}),
    ...(row.ranOn != null ? { ranOn: row.ranOn } : {}),
  }
}

function feedbackFromRow(row: typeof t.feedback.$inferSelect): TaskFeedback {
  return {
    id: row.id,
    taskId: row.taskId,
    canvasId: row.canvasId,
    agentName: row.agentName,
    ...(row.targetAgent != null ? { targetAgent: row.targetAgent } : {}),
    from: row.fromName,
    ...(row.fromUserId != null ? { fromUserId: row.fromUserId } : {}),
    ...runnerField(row.runner),
    text: row.text,
    at: row.at,
    ...(row.deliveredAt != null ? { deliveredAt: row.deliveredAt } : {}),
    ...(row.claimedBy != null ? { claimedBy: row.claimedBy } : {}),
    ...(row.claimedByResident != null ? { claimedByResident: row.claimedByResident } : {}),
    ...(row.completedAt != null ? { completedAt: row.completedAt } : {}),
    ...(row.failedAt != null ? { failedAt: row.failedAt } : {}),
    ...(row.failureReason != null ? { failureReason: row.failureReason } : {}),
    ...(row.reply != null ? { reply: row.reply } : {}),
    ...(row.ranOn != null ? { ranOn: row.ranOn } : {}),
  }
}

/** A canvas's newest tasks (and every card still on its board, however old: the cap bounds
 *  history, never open work) and newest feedback, newest first, after the writes still on
 *  their way to the table. */
export async function readTasks(canvasId: string): Promise<{ tasks: AgentTask[]; feedback: TaskFeedback[] }> {
  await Promise.all([pendingRowWrites(canvasId, t.tasks), pendingRowWrites(canvasId, t.feedback)])
  const [newest, openCards, feedbackRows] = await Promise.all([
    db.select().from(t.tasks).where(eq(t.tasks.canvasId, canvasId)).orderBy(desc(t.tasks.startedAt)).limit(LOG_CAP),
    db
      .select()
      .from(t.tasks)
      .where(and(eq(t.tasks.canvasId, canvasId), isNull(t.tasks.endedAt), isNotNull(t.tasks.queuedBy))),
    db.select().from(t.feedback).where(eq(t.feedback.canvasId, canvasId)).orderBy(desc(t.feedback.at)).limit(LOG_CAP),
  ])
  const ids = new Set(newest.map((row) => row.id))
  const older = openCards.filter((row) => !ids.has(row.id)).sort((a, b) => b.startedAt - a.startedAt)
  return { tasks: [...newest, ...older].map(taskFromRow), feedback: feedbackRows.map(feedbackFromRow) }
}

/** The canvas a task (or a feedback entry) is on: from its write still queued or given up (the
 *  row may not exist yet), else its row. */
export async function taskCanvasId(taskId: string): Promise<string | undefined> {
  const queued = rowCanvas(t.tasks, taskId)
  if (queued) return queued
  const [row] = await db.select({ canvasId: t.tasks.canvasId }).from(t.tasks).where(eq(t.tasks.id, taskId))
  return row?.canvasId
}

export async function feedbackCanvasId(feedbackId: string): Promise<string | undefined> {
  const queued = rowCanvas(t.feedback, feedbackId)
  if (queued) return queued
  const [row] = await db.select({ canvasId: t.feedback.canvasId }).from(t.feedback).where(eq(t.feedback.id, feedbackId))
  return row?.canvasId
}

/** Has a task or feedback write of this canvas not landed yet, on its way or given up? Its tasks
 *  stay in memory until it has. */
export function taskWritesPending(canvasId: string): boolean {
  return hasRowWrites(canvasId, t.tasks, t.feedback)
}

/** The canvas's tasks and feedback whose last write was given up: to save again from memory. */
export function lostTaskWrites(canvasId: string): { tasks: string[]; feedback: string[] } {
  return { tasks: lostRowIds(canvasId, t.tasks), feedback: lostRowIds(canvasId, t.feedback) }
}

/** For the home list, of canvases whose tasks are not in memory: the agents that worked on
 *  each among its newest tasks (one entry per name and owner, with when it last started), and
 *  its unfinished tasks. */
export async function readTaskSummaries(canvasIds: readonly string[]): Promise<{
  agents: { canvasId: string; name: string; owner: string | undefined; lastAt: number }[]
  open: Map<string, AgentTask[]>
}> {
  const open = new Map<string, AgentTask[]>()
  if (!canvasIds.length) return { agents: [], open }
  const ids = sql.join(
    canvasIds.map((id) => sql`${id}`),
    sql`, `,
  )
  const [agentRows, openRows] = await Promise.all([
    /* each canvas's newest tasks through (canvas_id, started_at): never its whole history */
    db.execute(sql`
      select n.canvas_id, n.agent_name, n.owner, max(n.started_at) as last_at
      from canvases c
      cross join lateral (
        select canvas_id, agent_name, owner, started_at from tasks
        where tasks.canvas_id = c.id order by tasks.started_at desc limit ${LOG_CAP}
      ) n
      where c.id in (${ids}) and n.agent_name <> ''
      group by n.canvas_id, n.agent_name, n.owner`),
    /* through tasks_open_idx: unfinished tasks are a handful */
    db
      .select()
      .from(t.tasks)
      .where(and(inArray(t.tasks.canvasId, [...canvasIds]), isNull(t.tasks.endedAt), isNull(t.tasks.failedAt)))
      .orderBy(desc(t.tasks.startedAt)),
  ])
  for (const row of openRows) open.set(row.canvasId, [...(open.get(row.canvasId) ?? []), taskFromRow(row)])
  const rows = (agentRows as unknown as { rows: Record<string, unknown>[] }).rows
  const agents = rows.map((row) => ({
    canvasId: String(row.canvas_id),
    name: String(row.agent_name),
    owner: row.owner == null ? undefined : String(row.owner),
    lastAt: Number(row.last_at),
  }))
  return { agents, open }
}

/** Canvases with an unfinished task: the ones a Live Activity can follow. */
export async function canvasesWithOpenTasks(): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ canvasId: t.tasks.canvasId })
    .from(t.tasks)
    .where(and(isNull(t.tasks.endedAt), isNull(t.tasks.failedAt)))
  return new Set(rows.map((row) => row.canvasId))
}

/** Of these canvases (every canvas, when not given), the ones with a board card no agent has
 *  claimed yet that a resident agent may pick up: not a repo card queued for the person's own
 *  agent (`payload.outside`). */
export async function canvasesWithWaitingCards(canvasIds?: readonly string[]): Promise<Set<string>> {
  if (canvasIds && !canvasIds.length) return new Set()
  const rows = await db
    .select({ canvasId: t.tasks.canvasId, kind: t.tasks.kind, payload: t.tasks.payload })
    .from(t.tasks)
    .where(
      and(
        isNull(t.tasks.endedAt),
        isNull(t.tasks.failedAt),
        isNotNull(t.tasks.queuedBy),
        eq(t.tasks.agentName, ''),
        canvasIds ? inArray(t.tasks.canvasId, [...canvasIds]) : undefined,
      ),
    )
  return new Set(
    rows.filter((row) => !repoCardFields(row.kind, row.payload).payload?.outside).map((row) => row.canvasId),
  )
}

/** Of these canvases, the ones with a comment asking an agent for work that no agent took yet. */
export async function canvasesWithWaitingComments(canvasIds: readonly string[]): Promise<Set<string>> {
  if (!canvasIds.length) return new Set()
  const rows = await db
    .selectDistinct({ canvasId: t.comments.canvasId })
    .from(t.comments)
    .where(
      and(
        eq(t.comments.forAgent, true),
        isNull(t.comments.claimedBy),
        isNull(t.comments.failedAt),
        isNull(t.comments.resolvedAt),
        inArray(t.comments.canvasId, [...canvasIds]),
      ),
    )
  return new Set(rows.map((row) => row.canvasId))
}

/** Of these canvases, the ones with feedback not handed to an agent yet. */
export async function canvasesWithWaitingFeedback(canvasIds: readonly string[]): Promise<Set<string>> {
  if (!canvasIds.length) return new Set()
  const rows = await db
    .selectDistinct({ canvasId: t.feedback.canvasId })
    .from(t.feedback)
    .where(
      and(isNull(t.feedback.deliveredAt), isNull(t.feedback.failedAt), inArray(t.feedback.canvasId, [...canvasIds])),
    )
  return new Set(rows.map((row) => row.canvasId))
}

/**
 * At boot, before anything reads a canvas's tasks: work the last process left half done ends
 * the way a person can see. A status task still open closes (no agent of that process will
 * post again); a server-side job (an import) it was running fails, its last word saying so; a
 * board card an agent had claimed pauses as failed for a person to retry. Feedback an agent had
 * taken and not finished fails too, retryable.
 */
export async function settleInterruptedWork(now = Date.now()): Promise<void> {
  const stopped = 'The agent stopped before finishing. Retry when you are ready.'
  const [openTasks, takenFeedback] = await Promise.all([
    db
      .select({
        id: t.tasks.id,
        agentName: t.tasks.agentName,
        queuedBy: t.tasks.queuedBy,
        failedAt: t.tasks.failedAt,
        failureReason: t.tasks.failureReason,
      })
      .from(t.tasks)
      .where(isNull(t.tasks.endedAt)),
    db
      .select({ id: t.feedback.id, claimedBy: t.feedback.claimedBy, claimedByResident: t.feedback.claimedByResident })
      .from(t.feedback)
      .where(and(isNotNull(t.feedback.deliveredAt), isNull(t.feedback.completedAt), isNull(t.feedback.failedAt))),
  ])
  const closed: string[] = []
  const claimedCards: string[] = []
  const writes: Promise<unknown>[] = []
  for (const row of openTasks) {
    if (row.queuedBy != null) {
      if (row.agentName && row.failedAt == null) claimedCards.push(row.id)
    } else if (isJobWorker(row.agentName)) {
      const status = `${row.agentName} was interrupted by a server restart — start it again`
      writes.push(
        db
          .update(t.tasks)
          .set({ endedAt: now, status, failedAt: row.failedAt ?? now, failureReason: row.failureReason ?? status })
          .where(eq(t.tasks.id, row.id)),
      )
    } else closed.push(row.id)
  }
  if (closed.length) writes.push(db.update(t.tasks).set({ endedAt: now }).where(inArray(t.tasks.id, closed)))
  if (claimedCards.length)
    writes.push(
      db.update(t.tasks).set({ failedAt: now, failureReason: stopped }).where(inArray(t.tasks.id, claimedCards)),
    )
  /* a resident run's claim (or, from before claims recorded it, a built-in agent's) is this
     process's own run; any other claim was an outside agent's, cut off from this server */
  const resident = takenFeedback.filter(
    (row) => row.claimedByResident ?? roleByAgentName(row.claimedBy ?? undefined, AGENT_ROLES) != null,
  )
  const outside = takenFeedback.filter((row) => !resident.includes(row))
  const failFeedback = (rows: { id: string }[], failureReason: string) => {
    const ids = rows.map((row) => row.id)
    if (ids.length)
      writes.push(db.update(t.feedback).set({ failedAt: now, failureReason }).where(inArray(t.feedback.id, ids)))
  }
  failFeedback(resident, stopped)
  failFeedback(outside, 'Interrupted by a server restart. Retry when you are ready.')
  await Promise.all(writes)
}

export function saveComment(c: ElementComment) {
  /* as committed now, like a canvas row */
  const snapshot = { ...c }
  queueRowWrite(t.comments, c.id, c.canvasId, () => writeComment(snapshot))
}

/** The comment's write, for a caller that must know it landed. */
export function saveCommentNow(c: ElementComment): Promise<void> {
  /* in the comment row's order, like its background saves */
  return awaited(
    inRowOrder(t.comments, c.id, c.canvasId, async () => {
      await writeComment(c)
      markRowSaved(t.comments, c.id)
    }),
  )
}

async function writeComment(c: ElementComment): Promise<void> {
  const row = {
    id: c.id,
    canvasId: c.canvasId,
    frameId: c.frameId ?? null,
    elementId: c.elementId ?? null,
    elementOrigin: c.elementOrigin ?? null,
    /* the pre-element-id anchor is spent once the comment is saved again */
    selector: null,
    snippet: c.snippet,
    pageId: c.pageId ?? null,
    x: c.x ?? null,
    y: c.y ?? null,
    fromName: c.from,
    fromUserId: c.fromUserId ?? null,
    authorKind: c.authorKind ?? null,
    editedAt: c.editedAt ?? null,
    text: c.text,
    at: c.at,
    forAgent: c.forAgent ?? false,
    targetAgent: c.targetAgent ?? null,
    claimedBy: c.claimedBy ?? null,
    claimedAt: c.claimedAt ?? null,
    failedAt: c.failedAt ?? null,
    failureReason: c.failureReason ?? null,
    resolvedBy: c.resolvedBy ?? null,
    resolvedAt: c.resolvedAt ?? null,
    parentId: c.parentId ?? null,
  }
  await db
    .insert(t.comments)
    .values(row)
    .onConflictDoUpdate({
      target: t.comments.id,
      set: {
        text: row.text,
        editedAt: row.editedAt,
        /* a moved thread keeps its id and takes a new anchor */
        frameId: row.frameId,
        elementId: row.elementId,
        elementOrigin: row.elementOrigin,
        selector: row.selector,
        snippet: row.snippet,
        pageId: row.pageId,
        x: row.x,
        y: row.y,
        /* a request handed back to the person is no longer the agent's */
        forAgent: row.forAgent,
        claimedBy: row.claimedBy,
        claimedAt: row.claimedAt,
        failedAt: row.failedAt,
        failureReason: row.failureReason,
        resolvedBy: row.resolvedBy,
        resolvedAt: row.resolvedAt,
      },
    })
}

/* A canvas's comments are read into memory when the canvas is in use (actions.comments) and
   dropped when it is left; boot reads none. What spans canvases asks the table. */

/** How many comments of a canvas memory keeps, newest first. */
const COMMENTS_KEPT = 100

function commentOf(row: typeof t.comments.$inferSelect): ElementComment {
  return {
    id: row.id,
    canvasId: row.canvasId,
    ...(row.frameId != null ? { frameId: row.frameId } : {}),
    ...(row.elementId != null ? { elementId: row.elementId } : {}),
    ...(row.elementOrigin != null ? { elementOrigin: row.elementOrigin } : {}),
    snippet: row.snippet,
    ...(row.pageId != null ? { pageId: row.pageId } : {}),
    ...(row.x != null ? { x: row.x } : {}),
    ...(row.y != null ? { y: row.y } : {}),
    from: row.fromName,
    ...(row.fromUserId != null ? { fromUserId: row.fromUserId } : {}),
    text: row.text,
    at: row.at,
    ...(row.forAgent ? { forAgent: true } : {}),
    ...(row.authorKind ? { authorKind: row.authorKind } : {}),
    ...(row.editedAt != null ? { editedAt: row.editedAt } : {}),
    ...(row.targetAgent != null ? { targetAgent: row.targetAgent } : {}),
    ...(row.claimedBy != null ? { claimedBy: row.claimedBy } : {}),
    ...(row.claimedAt != null ? { claimedAt: row.claimedAt } : {}),
    ...(row.failedAt != null ? { failedAt: row.failedAt } : {}),
    ...(row.failureReason != null ? { failureReason: row.failureReason } : {}),
    ...(row.resolvedBy != null ? { resolvedBy: row.resolvedBy } : {}),
    ...(row.resolvedAt != null ? { resolvedAt: row.resolvedAt } : {}),
    ...(row.parentId != null ? { parentId: row.parentId } : {}),
  }
}

/** A canvas's newest `COMMENTS_KEPT` comments, newest first, with the writes still on their way. */
export async function readComments(canvasId: string): Promise<ElementComment[]> {
  await pendingRowWrites(canvasId, t.comments)
  const rows = await db
    .select()
    .from(t.comments)
    .where(eq(t.comments.canvasId, canvasId))
    .orderBy(desc(t.comments.at))
    .limit(COMMENTS_KEPT)
  return rows.map(commentOf)
}

/** Is a comment write of this canvas queued, in flight, or given up with no later one landed?
 *  Then memory holds what the table does not, and its comments stay in memory. */
export function commentWritePending(canvasId: string): boolean {
  return hasRowWrites(canvasId, t.comments)
}

/** The canvas a comment is on, by its id alone (a link, a route), or undefined for none. */
export async function readCommentCanvas(commentId: string): Promise<string | undefined> {
  await pendingRow(t.comments, commentId)
  const [row] = await db.select({ canvasId: t.comments.canvasId }).from(t.comments).where(eq(t.comments.id, commentId))
  return row?.canvasId
}

/** Does a comment on this canvas ask an agent for work nobody has taken yet? */
export async function hasOpenAgentComments(canvasId: string): Promise<boolean> {
  await pendingRowWrites(canvasId, t.comments)
  const [row] = await db
    .select({ id: t.comments.id })
    .from(t.comments)
    .where(
      and(
        eq(t.comments.canvasId, canvasId),
        eq(t.comments.forAgent, true),
        isNull(t.comments.claimedBy),
        isNull(t.comments.failedAt),
        isNull(t.comments.resolvedAt),
      ),
    )
    .limit(1)
  return !!row
}

/** At boot: a request an agent had claimed but not finished when the process stopped will not
 *  be finished, so it is failed, for the person to retry. Then the comments still anchored by a
 *  positional CSS path from before element ids: comment id -> that path. */
async function bootComments(): Promise<Map<string, string>> {
  await db
    .update(t.comments)
    .set({ failedAt: Date.now(), failureReason: 'The agent stopped before finishing. Retry when you are ready.' })
    .where(and(isNotNull(t.comments.claimedBy), isNull(t.comments.resolvedAt), isNull(t.comments.failedAt)))
  const legacy = await db
    .select({ id: t.comments.id, selector: t.comments.selector })
    .from(t.comments)
    .where(
      and(isNull(t.comments.elementId), isNotNull(t.comments.frameId), notInArray(t.comments.selector, ['', 'body'])),
    )
  return new Map(legacy.flatMap(({ id, selector }) => (selector ? [[id, selector] as const] : [])))
}

/* Activity lines are never held in memory: each is written here and sent to the canvas's room
   as it happens, and read back from the table when something shows them (the Activity tab, the
   home feed). */

function activityItem(row: typeof t.activity.$inferSelect): ActivityItem {
  return {
    id: row.id,
    actorName: row.actorName,
    actorKind: row.actorKind as ActivityItem['actorKind'],
    actorColor: row.actorColor,
    message: row.message,
    ...(row.frameId != null ? { frameId: row.frameId } : {}),
    at: row.at,
  }
}

/** A canvas's newest activity lines, newest first: with the lines still on their way to the
 *  table, so a reader who joined after one was sent to the room still gets it. */
export async function readActivity(canvasId: string, limit: number): Promise<ActivityItem[]> {
  await pendingRowWrites(canvasId, t.activity)
  const rows = await db
    .select()
    .from(t.activity)
    .where(eq(t.activity.canvasId, canvasId))
    .orderBy(desc(t.activity.at))
    .limit(limit)
  return rows.map(activityItem)
}

/** The newest activity lines across these canvases, newest first, each with its canvas. */
export async function readRecentActivity(
  canvasIds: readonly string[],
  limit: number,
): Promise<(ActivityItem & { canvasId: string })[]> {
  if (!canvasIds.length) return []
  /* each canvas's newest few through (canvas_id, at), then the newest of those: never every row */
  const result = await db.execute(sql`
    select a.id, a.canvas_id, a.actor_name, a.actor_kind, a.actor_color, a.message, a.frame_id, a.at
    from canvases c
    cross join lateral (
      select * from activity where activity.canvas_id = c.id order by activity.at desc limit ${limit}
    ) a
    where c.id in (${sql.join(
      canvasIds.map((id) => sql`${id}`),
      sql`, `,
    )})
    order by a.at desc
    limit ${limit}`)
  const rows = (result as unknown as { rows: Record<string, unknown>[] }).rows
  return rows.map((row) => ({
    ...activityItem({
      id: String(row.id),
      canvasId: String(row.canvas_id),
      actorName: String(row.actor_name),
      actorKind: String(row.actor_kind),
      actorColor: String(row.actor_color),
      message: String(row.message),
      frameId: row.frame_id == null ? null : String(row.frame_id),
      at: Number(row.at),
    }),
    canvasId: String(row.canvas_id),
  }))
}

export function saveActivity(canvasId: string, item: ActivityItem) {
  queueRowWrite(t.activity, item.id, canvasId, () =>
    db
      .insert(t.activity)
      .values({
        id: item.id,
        canvasId,
        actorName: item.actorName,
        actorKind: item.actorKind,
        actorColor: item.actorColor,
        message: item.message,
        frameId: item.frameId ?? null,
        at: item.at,
      })
      .onConflictDoNothing(),
  )
}

/** What this module has waiting for the database, counted: frames not yet stored (on their
 *  debounce, in flight or failed), queued version and component writes, and the background
 *  writes in flight (`swallow`: canvas rows, comments, activity, the task and feedback queues),
 *  and the writes callers await (`awaited`: canvas and page copies). */
export function pendingWrites() {
  return {
    frames: frameQueue.dirtyCount(),
    versions: versionCount(),
    components: componentCount(),
    ...writeCounts(),
  }
}

/** Shutdown: every write this module has waiting, landed, and what was waiting when it began.
 *  A component write waiting out a retry gets its last try at once, every dirty frame is written
 *  (a failed one included, not only the debounced ones), then `settleWrites` waits for the rest,
 *  the background writes and the task and feedback queues among them, again while one leaves
 *  another behind. */
export async function flush(getFrame: (id: string) => Frame | undefined): Promise<ReturnType<typeof pendingWrites>> {
  const waiting = pendingWrites()
  /* a frame's row waits for its canvas's component writes (it may hold references to them),
     and must not sit out a retry's wait behind one */
  stopRetryDelays()
  await frameQueue.drain(getFrame, true)
  await settleWrites(getFrame)
  return waiting
}

/** The writes this module has waiting, landed: the last part of `flush`, and for tests
 *  (`POST /test/settle-writes`, behind DOOP_TEST_HOOKS) a way to read stored state or restart the
 *  server without sleeping past FRAME_DEBOUNCE_MS. A debounced frame row is written now instead of
 *  when its timer fires; then queued version and component writes, every background write
 *  (`swallow`) and the writes callers await (`awaited`) are awaited, again while one leaves another behind. On its own it leaves the server as it runs: a failed component write keeps its retry
 *  wait (up to 35 s), a frame whose write failed is not tried again, and actor content is not
 *  drained. */
export async function settleWrites(getFrame: (id: string) => Frame | undefined): Promise<void> {
  const idle = () => {
    const { background, awaited } = writeCounts()
    return !frameQueue.scheduled() && !versionCount() && !componentCount() && !background && !awaited
  }
  for (let round = 0; round < 20; round++) {
    await frameQueue.drain(getFrame, false)
    await pendingVersionWrites(() => true)
    await pendingComponentWrites()
    await waitForWrites()
    if (idle()) return
  }
  throw new Error('database writes kept coming after 20 rounds')
}

/* ------------------------------------------------------------------ */
/* Boot hydration                                                     */
/* ------------------------------------------------------------------ */

export interface Hydrated {
  /** comment id -> the positional CSS path an element comment was anchored
   *  by before element ids; `backfillElementIds` turns each into a stamp */
  legacyCommentSelectors: Map<string, string>
}

const LOG_CAP = 100

/* every column but the retired inline history, which is most of the table's bytes */
const { legacyHistory: _legacyHistory, ...componentColumns } = getTableColumns(t.components)

/** What boot reads: no canvas (each is read when something opens it, `store.open`), only the
 *  comments still anchored the old way. */
export async function hydrate(): Promise<Hydrated> {
  const legacyCommentSelectors = await bootComments()
  /* earlier revisions are read per canvas when something needs them (store.loadRevisions) */
  forgetRevisionsFiled()
  return { legacyCommentSelectors }
}

/** Has the database any canvas at all? What boot asks before it seeds or imports, since it reads
 *  no canvas. */
export async function anyCanvas(): Promise<boolean> {
  const [row] = await db.select({ id: t.canvases.id }).from(t.canvases).limit(1)
  return row !== undefined
}

/** One canvas: its row, its frames without their HTML, members, components, tokens and guidelines.
 *  What `store.open` reads for a canvas that is not in memory. Undefined when it has no row. */
export async function readCanvas(canvasId: string): Promise<Canvas | undefined> {
  const [[c], frameRows, guidelineRows, componentRows, tokenRows, memberRows] = await Promise.all([
    db.select().from(t.canvases).where(eq(t.canvases.id, canvasId)),
    /* every column but html: frame HTML is most of the database and loads
       per canvas when something needs it (store.load) */
    db.select(frameMetaColumns).from(t.frames).where(eq(t.frames.canvasId, canvasId)),
    db.select().from(t.guidelines).where(eq(t.guidelines.canvasId, canvasId)).orderBy(t.guidelines.name),
    db
      .select(componentColumns)
      .from(t.components)
      .where(eq(t.components.canvasId, canvasId))
      .orderBy(t.components.name),
    db
      .select()
      .from(t.designTokens)
      .where(eq(t.designTokens.canvasId, canvasId))
      .orderBy(t.designTokens.order, t.designTokens.name),
    db.select().from(t.canvasMembers).where(eq(t.canvasMembers.canvasId, canvasId)).orderBy(t.canvasMembers.addedAt),
  ])

  if (!c) return undefined
  const canvas: Canvas = {
    id: c.id,
    name: c.name,
    pages: c.pages ?? undefined,
    ...(c.guides?.length ? { guides: c.guides } : {}),
    ...(c.printColors?.length ? { printColors: c.printColors } : {}),
    ...(c.tokenThemes?.length ? { tokenThemes: c.tokenThemes } : {}),
    ...(!c.decisionCaptureEnabled ? { decisionCaptureEnabled: false } : {}),
    ownerId: c.ownerId ?? undefined,
    /* 'view' / 'comment' / 'edit'; null and anything unknown read as private */
    linkAccess: storedLinkAccess(c.linkAccess),
    ...(c.publishedAt != null ? { publishedAt: c.publishedAt } : {}),
    ...(c.description ? { description: c.description } : {}),
    ...(isCommunityCategory(c.category) ? { category: c.category } : {}),
    ...(c.copyCount ? { copyCount: c.copyCount } : {}),
    ...(c.workspaceId ? { workspaceId: c.workspaceId } : {}),
    ...(c.workspaceId && c.folderId ? { folderId: c.folderId } : {}),
    ...(c.frameStore === 'actor' ? { frameStore: 'actor' as const } : {}),
    ...(c.thumbnailFrameId ? { thumbnailFrameId: c.thumbnailFrameId } : {}),
    ...(c.previewFrameId != null ? { previewFrameId: c.previewFrameId } : {}),
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    frames: [],
  }
  for (const m of memberRows) {
    ;(canvas.memberIds ??= []).push(m.userId)
    if (m.role === 'view' || m.role === 'comment') canvas.memberRoles = { ...canvas.memberRoles, [m.userId]: m.role }
  }
  for (const f of frameRows) {
    /* rows written before shared/frameFields.ts `frameRowFields` may hold false or a turn of 0 */
    const frame = normalizeFrameFields(f) as Frame
    unloadHtml(frame)
    canvas.frames.push(frame)
  }
  canvas.frames.sort(byStack)
  /* canvas-actors: its frames come from their rows like any other; the actor is read on load */
  noteActorCanvases([canvas])
  for (const row of componentRows) {
    const { canvasId: _canvasId, code, source, communityOrigin, status, deletedAt, deletedBy, renderRev, ...def } = row
    const read: ComponentDef = {
      ...def,
      ...(renderRev != null && renderRev < def.rev ? { renderRev } : {}),
      history: [],
      ...(code ? { code } : {}),
      ...(source ? { source } : {}),
      ...(communityOrigin ? { communityOrigin } : {}),
      ...(status === 'deleted' ? { status, deletedAt: deletedAt ?? def.updatedAt, deletedBy: deletedBy ?? '' } : {}),
    }
    noteStored(read)
    ;(canvas.components ??= []).push(read)
  }
  for (const g of guidelineRows) {
    ;(canvas.guidelines ??= []).push({
      name: g.name,
      markdown: g.markdown,
      ...(g.title != null ? { title: g.title } : {}),
      updatedAt: g.updatedAt,
      updatedBy: g.updatedBy,
      ...(g.x != null ? { x: g.x } : {}),
      ...(g.y != null ? { y: g.y } : {}),
    })
  }
  for (const row of tokenRows) {
    ;(canvas.tokens ??= []).push({
      name: row.name,
      type: row.type as TokenType,
      value: row.value,
      ...(row.themes && Object.keys(row.themes).length ? { themes: row.themes } : {}),
      ...(row.description != null ? { description: row.description } : {}),
      order: row.order,
      updatedAt: row.updatedAt,
      updatedBy: row.updatedBy,
    })
  }
  return canvas
}

/** The canvas a frame is on, from its row: for a route or tool that names a frame of a canvas
 *  that is not in memory (`store.openFrame`). */
export async function frameCanvasId(frameId: string): Promise<string | undefined> {
  const [row] = await db.select({ canvasId: t.frames.canvasId }).from(t.frames).where(eq(t.frames.id, frameId))
  return row?.canvasId
}

/** Is a write of this canvas's rows queued, in flight or given up (its canvas row, frames,
 *  versions, components, tokens, guidelines...)? Then memory holds what the tables do not, and
 *  the canvas stays in memory (`store.evictIdle`). */
export function canvasWritesPending(canvas: Canvas): boolean {
  if (hasRowWrites(canvas.id) || hasVersionWrites(canvas.id)) return true
  for (const of of frameDeletes.values()) if (of === canvas.id) return true
  return componentWritePending(canvas.id) || canvas.frames.some((frame) => frameWritePending(frame.id))
}

/** A canvas's newest `LOG_CAP` decisions and proposals, newest first, after the writes still on
 *  their way to the table: read when the canvas opens (server/actions/memory.ts `memoryLogsGate`). */
export async function readMemoryLogs(
  canvasId: string,
): Promise<{ decisions: DesignDecision[]; proposals: MemoryProposal[] }> {
  await Promise.all([pendingRowWrites(canvasId, t.decisions), pendingRowWrites(canvasId, t.memoryProposals)])
  const [decisionRows, proposalRows] = await Promise.all([
    db
      .select()
      .from(t.decisions)
      .where(eq(t.decisions.canvasId, canvasId))
      .orderBy(desc(t.decisions.at))
      .limit(LOG_CAP),
    db
      .select()
      .from(t.memoryProposals)
      .where(eq(t.memoryProposals.canvasId, canvasId))
      .orderBy(desc(t.memoryProposals.at))
      .limit(LOG_CAP),
  ])
  return {
    decisions: decisionRows.map((row) => ({
      id: row.id,
      text: row.text,
      ...(row.summary != null ? { summary: row.summary } : {}),
      source: row.source as DesignDecision['source'],
      ...(row.frameId != null ? { frameId: row.frameId } : {}),
      from: row.fromName,
      ...(row.agentName != null ? { agentName: row.agentName } : {}),
      at: row.at,
      ...(row.distilledAt != null ? { distilledAt: row.distilledAt } : {}),
    })),
    proposals: proposalRows.map((row) => ({
      id: row.id,
      guideName: row.guideName,
      ...(row.guideTitle != null ? { guideTitle: row.guideTitle } : {}),
      rule: row.rule,
      rationale: row.rationale,
      basedOn: row.basedOn.split(',').filter(Boolean),
      at: row.at,
      status: row.status as MemoryProposal['status'],
      ...(row.resolvedBy != null ? { resolvedBy: row.resolvedBy } : {}),
      ...(row.resolvedAt != null ? { resolvedAt: row.resolvedAt } : {}),
    })),
  }
}

/** Is a decision or proposal write of the canvas on its way, or given up (memory holds what the
 *  row lacks)? The ids given up, to save again from memory. */
export function memoryLogWrites(canvasId: string): {
  pending: boolean
  lost: { decisions: string[]; proposals: string[] }
} {
  return {
    pending: hasRowWrites(canvasId, t.decisions, t.memoryProposals),
    lost: { decisions: lostRowIds(canvasId, t.decisions), proposals: lostRowIds(canvasId, t.memoryProposals) },
  }
}

/** How many style guides each of these canvases has, from the table: for a list whose canvases
 *  are not all in memory (a canvas leaves memory only once its writes have landed). */
export async function guidelineCounts(canvasIds: readonly string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>()
  if (!canvasIds.length) return counts
  const rows = await db
    .select({ canvasId: t.guidelines.canvasId, n: sql<number>`count(*)::int` })
    .from(t.guidelines)
    .where(inArray(t.guidelines.canvasId, [...canvasIds]))
    .groupBy(t.guidelines.canvasId)
  for (const row of rows) counts.set(row.canvasId, Number(row.n))
  return counts
}

/** One-time import of the pre-DB data/store.json so existing canvases survive. */
export async function importLegacyJson(): Promise<Canvas[] | null> {
  const file = path.join(process.cwd(), 'data', 'store.json')
  let parsed: Canvas[]
  try {
    parsed = JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return null
  }
  if (!Array.isArray(parsed) || parsed.length === 0) return null
  for (const c of parsed) {
    await db
      .insert(t.canvases)
      .values({ id: c.id, name: c.name, createdAt: c.createdAt, updatedAt: c.updatedAt })
      .onConflictDoNothing()
    for (const f of c.frames) await frameQueue.writeFrame(f)
  }
  fs.renameSync(file, `${file}.imported`)
  console.log(`[db] imported ${parsed.length} canvas(es) from legacy store.json`)
  return parsed
}

/** canvas-actors: make a canvas's frames rows match what its actor holds (the
 *  actor is the authority). A missing or older row is written, a row for a
 *  frame the actor does not hold is dropped. `frames` are the ones read whole,
 *  `heldIds` every frame the actor holds (by default the ones read). `rows` is
 *  what the rows said, as the store held them. Best effort: a failure is
 *  logged and returns false, and the next load tries again. */
export async function alignActorFrameRows(
  canvasId: string,
  frames: readonly Frame[],
  rows: readonly { id: string; updatedAt: number }[],
  heldIds: readonly string[] = frames.map((frame) => frame.id),
): Promise<boolean> {
  const versions = new Map(rows.map((row) => [row.id, row.updatedAt]))
  const stale = frames.filter((frame) => versions.get(frame.id) !== frame.updatedAt)
  const held = new Set(heldIds)
  const orphans = rows.filter((row) => !held.has(row.id)).map((row) => row.id)
  if (!stale.length && !orphans.length) return true
  try {
    await db.transaction(async (tx) => {
      for (const frame of stale) {
        const loaded = htmlLoaded(frame)
        const row = { ...frameRow(frame, ''), assetRefsPending: loaded ? null : true }
        const { id: _id, createdAt: _createdAt, ...set } = row
        await tx.insert(t.frames).values(row).onConflictDoUpdate({ target: t.frames.id, set })
        if (loaded) await syncAssetRefs(frame, frame.html, tx)
      }
      if (orphans.length)
        await tx.delete(t.frames).where(and(eq(t.frames.canvasId, canvasId), inArray(t.frames.id, orphans)))
    })
    // A metadata-only open queues the ordinary unloaded-frame refs repair once
    // the store holds the reconciled membership (store.fillFromActor).
    if (orphans.length) await db.delete(t.assetRefs).where(inArray(t.assetRefs.frameId, orphans))
    return true
  } catch (error) {
    console.error('[canvas actors] could not align frame rows', canvasId, error)
    return false
  }
}
