import { and, eq, inArray } from 'drizzle-orm'
import { nanoid } from 'nanoid'
import { db } from './db/index.ts'
import * as writes from './db/writes/lifecycle.ts'
import * as t from './db/schema.ts'
import { afterCommit, recordUndo } from './journal.ts'
import { accessWrite } from './accessReads.ts'
import {
  MAX_FOLDER_DEPTH,
  higherFolderRole,
  isFolderAccess,
  isFolderRole,
  isPrincipalType,
  type FolderAccess,
  type FolderRole,
  type PrincipalType,
} from '../shared/folders.ts'

/**
 * Folders and user groups: the state behind who opens which canvas of a
 * workspace (shared/folders.ts; the gate itself is server/access.ts). Like
 * workspace membership it lives in memory, since canvasRole reads it on every
 * request, room message and MCP call, and is written through to the database
 * once the operation commits.
 *
 * Access is set on top-level folders only: `access` for the workspace's other
 * members, and grants to people and groups. A subfolder is for sorting and
 * follows its top-level folder. This module knows nothing of workspace roles;
 * owners and admins are server/access.ts's business.
 *
 * Every write that changes who sees what (a folder made or deleted, its access,
 * a grant, a group made or gone, a member in or out of one) is stored before
 * memory changes and before it answers (accessReads.ts `accessWrite`): access is
 * read from the database, and the database refusing it changes nothing, the
 * caller hearing AccessNotSaved. Renames are written through once the operation
 * commits.
 */

export interface FolderRecord {
  id: string
  workspaceId: string
  parentId: string | null
  name: string
  /** meaningful on a top-level folder; a subfolder keeps 'edit' and follows its top folder */
  access: FolderAccess
  createdBy: string
  createdAt: number
  updatedAt: number
}

export interface GroupRecord {
  id: string
  workspaceId: string
  name: string
  createdBy: string
  createdAt: number
  updatedAt: number
}

export interface Grant {
  principalType: PrincipalType
  principalId: string
  role: FolderRole
}

const folderRecords = new Map<string, FolderRecord>()
/** top-level folder id -> `${type}:${id}` -> grant */
const grants = new Map<string, Map<string, Grant>>()
const groupRecords = new Map<string, GroupRecord>()
/** group id -> member user ids */
const groupMembers = new Map<string, Set<string>>()
/** user id -> the groups they are in */
const groupsByUser = new Map<string, Set<string>>()

/* a rename, written through once the operation commits and not awaited */
function swallow(p: Promise<unknown>) {
  writes.swallow(p, 'folders.write')
}

const grantKey = (type: PrincipalType, id: string) => `${type}:${id}`

/* Who hears that access inside a workspace changed (server/realtime/access.ts): its open
   rooms get each connection's new role, and its members' dashboards refetch. */
let accessListener: (workspaceId: string) => void = () => {}

export function onAccessChanged(listener: (workspaceId: string) => void) {
  accessListener = listener
}

/** Tell the rooms and dashboards of a workspace: at once, since the change is stored already and
 *  stays whatever the rest of the operation does. */
export function accessChanged(workspaceId: string) {
  accessListener(workspaceId)
}

export async function hydrateFolders(): Promise<void> {
  const [folderRows, grantRows, groupRows, memberRows] = await Promise.all([
    db.select().from(t.folders),
    db.select().from(t.folderGrants),
    db.select().from(t.userGroups),
    db.select().from(t.userGroupMembers),
  ])
  folderRecords.clear()
  grants.clear()
  groupRecords.clear()
  groupMembers.clear()
  groupsByUser.clear()
  for (const r of folderRows) {
    folderRecords.set(r.id, {
      id: r.id,
      workspaceId: r.workspaceId,
      parentId: r.parentId,
      name: r.name,
      access: isFolderAccess(r.access) ? r.access : 'edit',
      createdBy: r.createdBy,
      createdAt: r.createdAt,
      updatedAt: r.updatedAt,
    })
  }
  for (const r of grantRows) {
    if (!folderRecords.has(r.folderId) || !isPrincipalType(r.principalType) || !isFolderRole(r.role)) continue
    grantsOf(r.folderId).set(grantKey(r.principalType, r.principalId), {
      principalType: r.principalType,
      principalId: r.principalId,
      role: r.role,
    })
  }
  for (const r of groupRows) groupRecords.set(r.id, { ...r })
  for (const r of memberRows) if (groupRecords.has(r.groupId)) indexMember(r.groupId, r.userId)
}

function grantsOf(folderId: string): Map<string, Grant> {
  let map = grants.get(folderId)
  if (!map) grants.set(folderId, (map = new Map()))
  return map
}

function indexMember(groupId: string, userId: string) {
  let members = groupMembers.get(groupId)
  if (!members) groupMembers.set(groupId, (members = new Set()))
  members.add(userId)
  let groups = groupsByUser.get(userId)
  if (!groups) groupsByUser.set(userId, (groups = new Set()))
  groups.add(groupId)
}

function unindexMember(groupId: string, userId: string) {
  groupMembers.get(groupId)?.delete(userId)
  groupsByUser.get(userId)?.delete(groupId)
}

/* ---- reads ---- */

export function getFolder(id: string | undefined): FolderRecord | undefined {
  return id ? folderRecords.get(id) : undefined
}

/** The top-level folder a folder sits under (itself when it is one). Undefined
 *  for a folder that is gone or a chain that does not end, so access fails closed. */
export function rootFolder(id: string): FolderRecord | undefined {
  let folder = folderRecords.get(id)
  for (let depth = 0; folder && depth < MAX_FOLDER_DEPTH; depth++) {
    if (!folder.parentId) return folder
    folder = folderRecords.get(folder.parentId)
  }
  return undefined
}

/** How many levels down a folder is: 1 for a top-level folder. */
export function depthOf(id: string): number {
  let depth = 0
  for (let folder = folderRecords.get(id); folder && depth <= MAX_FOLDER_DEPTH; depth++)
    folder = folder.parentId ? folderRecords.get(folder.parentId) : undefined
  return depth
}

export function foldersIn(workspaceId: string): FolderRecord[] {
  return [...folderRecords.values()]
    .filter((f) => f.workspaceId === workspaceId)
    .sort((a, b) => a.name.localeCompare(b.name) || a.createdAt - b.createdAt)
}

export function hasSubfolders(id: string): boolean {
  for (const f of folderRecords.values()) if (f.parentId === id) return true
  return false
}

/** The grants of a top-level folder. */
export function grantsOn(folderId: string): Grant[] {
  return [...(grants.get(folderId)?.values() ?? [])]
}

/** The most a folder's grants give this person: their own grant and their groups'. */
export function grantedRole(folderId: string, userId: string): FolderRole | null {
  const map = grants.get(folderId)
  if (!map) return null
  let best: FolderRole | null = map.get(grantKey('user', userId))?.role ?? null
  for (const groupId of groupsByUser.get(userId) ?? [])
    best = higherFolderRole(best, map.get(grantKey('group', groupId))?.role ?? null)
  return best
}

export function getGroup(id: string | undefined): GroupRecord | undefined {
  return id ? groupRecords.get(id) : undefined
}

export function groupsIn(workspaceId: string): GroupRecord[] {
  return [...groupRecords.values()]
    .filter((g) => g.workspaceId === workspaceId)
    .sort((a, b) => a.name.localeCompare(b.name) || a.createdAt - b.createdAt)
}

export function groupMemberIds(groupId: string): string[] {
  return [...(groupMembers.get(groupId) ?? [])]
}

/* ---- folder writes ---- */

export async function createFolder(
  workspaceId: string,
  name: string,
  parentId: string | null,
  by: string,
): Promise<FolderRecord> {
  const now = Date.now()
  const folder: FolderRecord = {
    id: nanoid(10),
    workspaceId,
    parentId,
    name,
    access: 'edit',
    createdBy: by,
    createdAt: now,
    updatedAt: now,
  }
  await accessWrite(
    db.transaction(async (tx) => {
      /* its parent is held while it is made: one deleted meanwhile takes no subfolder (`deleteFolder`) */
      if (parentId) {
        const [parent] = await tx
          .select({ id: t.folders.id })
          .from(t.folders)
          .where(eq(t.folders.id, parentId))
          .for('share')
        if (!parent) throw new Error(`folder ${parentId} is gone`)
      }
      await tx.insert(t.folders).values({ ...folder, access: storedAccess(folder.access) })
    }),
  )
  folderRecords.set(folder.id, folder)
  return folder
}

/** null stands for edit, the open default */
function storedAccess(access: FolderAccess): string | null {
  return access === 'edit' ? null : access
}

export function renameFolder(folder: FolderRecord, name: string) {
  const before = { name: folder.name, updatedAt: folder.updatedAt }
  folder.name = name
  folder.updatedAt = Date.now()
  recordUndo(() => Object.assign(folder, before))
  const updatedAt = folder.updatedAt
  afterCommit(() => swallow(db.update(t.folders).set({ name, updatedAt }).where(eq(t.folders.id, folder.id))))
}

/** Saved before it answers: see the header. */
export async function setFolderAccess(folder: FolderRecord, access: FolderAccess): Promise<void> {
  const updatedAt = Date.now()
  await accessWrite(
    db
      .update(t.folders)
      .set({ access: storedAccess(access), updatedAt })
      .where(eq(t.folders.id, folder.id)),
  )
  folder.access = access
  folder.updatedAt = updatedAt
  accessChanged(folder.workspaceId)
}

/** Remove an empty folder with its grants. False, and nothing removed, when it holds a canvas or
 *  a subfolder as the database has them: the folder's row is taken first, which a move into it and
 *  a subfolder made in it hold (`persist.writeCanvasAccess`, `createFolder`), so one that lands
 *  while this runs is either seen here or refused there. */
export async function deleteFolder(folder: FolderRecord): Promise<boolean> {
  const deleted = await accessWrite(
    db.transaction(async (tx) => {
      await tx.select({ id: t.folders.id }).from(t.folders).where(eq(t.folders.id, folder.id)).for('update')
      const [canvas] = await tx
        .select({ id: t.canvases.id })
        .from(t.canvases)
        .where(eq(t.canvases.folderId, folder.id))
        .limit(1)
      const [child] = await tx
        .select({ id: t.folders.id })
        .from(t.folders)
        .where(eq(t.folders.parentId, folder.id))
        .limit(1)
      if (canvas || child) return false
      await tx.delete(t.folderGrants).where(eq(t.folderGrants.folderId, folder.id))
      await tx.delete(t.folders).where(eq(t.folders.id, folder.id))
      return true
    }),
  )
  if (!deleted) return false
  folderRecords.delete(folder.id)
  grants.delete(folder.id)
  accessChanged(folder.workspaceId)
  return true
}

/** Share a top-level folder with a person or group at `role`, or (null) stop.
 *  Saved before it answers, since a change of role can lower one: see the header. */
export async function setGrant(
  folder: FolderRecord,
  principal: Omit<Grant, 'role'>,
  role: FolderRole | null,
  by: string,
): Promise<void> {
  await accessWrite(
    role
      ? db
          .insert(t.folderGrants)
          .values({ folderId: folder.id, ...principal, role, addedBy: by, addedAt: Date.now() })
          .onConflictDoUpdate({
            target: [t.folderGrants.folderId, t.folderGrants.principalType, t.folderGrants.principalId],
            set: { role },
          })
      : db
          .delete(t.folderGrants)
          .where(
            and(
              eq(t.folderGrants.folderId, folder.id),
              eq(t.folderGrants.principalType, principal.principalType),
              eq(t.folderGrants.principalId, principal.principalId),
            ),
          ),
  )
  const key = grantKey(principal.principalType, principal.principalId)
  if (role) grantsOf(folder.id).set(key, { ...principal, role })
  else grants.get(folder.id)?.delete(key)
  accessChanged(folder.workspaceId)
}

/* ---- group writes ---- */

export async function createGroup(workspaceId: string, name: string, by: string): Promise<GroupRecord> {
  const now = Date.now()
  const group: GroupRecord = { id: nanoid(10), workspaceId, name, createdBy: by, createdAt: now, updatedAt: now }
  await accessWrite(db.insert(t.userGroups).values(group))
  groupRecords.set(group.id, group)
  return group
}

export function renameGroup(group: GroupRecord, name: string) {
  const before = { name: group.name, updatedAt: group.updatedAt }
  group.name = name
  group.updatedAt = Date.now()
  recordUndo(() => Object.assign(group, before))
  const updatedAt = group.updatedAt
  afterCommit(() => swallow(db.update(t.userGroups).set({ name, updatedAt }).where(eq(t.userGroups.id, group.id))))
}

/** A group goes, and with it every folder grant that named it. Saved before it
 *  answers: see the header. */
export async function deleteGroup(group: GroupRecord): Promise<void> {
  await accessWrite(
    db.transaction(async (tx) => {
      await tx
        .delete(t.folderGrants)
        .where(and(eq(t.folderGrants.principalType, 'group'), eq(t.folderGrants.principalId, group.id)))
      await tx.delete(t.userGroupMembers).where(eq(t.userGroupMembers.groupId, group.id))
      await tx.delete(t.userGroups).where(eq(t.userGroups.id, group.id))
    }),
  )
  for (const userId of groupMemberIds(group.id)) unindexMember(group.id, userId)
  for (const map of grants.values()) map.delete(grantKey('group', group.id))
  groupMembers.delete(group.id)
  groupRecords.delete(group.id)
  accessChanged(group.workspaceId)
}

/** Add a workspace member to a group; false when they are in it already. */
export async function addGroupMember(group: GroupRecord, userId: string, by: string): Promise<boolean> {
  if (groupMembers.get(group.id)?.has(userId)) return false
  await accessWrite(
    db
      .insert(t.userGroupMembers)
      .values({ groupId: group.id, userId, addedBy: by, addedAt: Date.now() })
      .onConflictDoNothing(),
  )
  indexMember(group.id, userId)
  accessChanged(group.workspaceId)
  return true
}

/** Take someone out of a group; false when they were not in it. Saved before it
 *  answers: see the header. */
export async function removeGroupMember(group: GroupRecord, userId: string): Promise<boolean> {
  if (!groupMembers.get(group.id)?.has(userId)) return false
  await accessWrite(
    db
      .delete(t.userGroupMembers)
      .where(and(eq(t.userGroupMembers.groupId, group.id), eq(t.userGroupMembers.userId, userId))),
  )
  unindexMember(group.id, userId)
  accessChanged(group.workspaceId)
  return true
}

/* ---- a member leaves, a workspace goes ---- */

/** Remove grants and membership together. A failed cleanup leaves the
 *  membership in place so removal can be retried without reviving old grants. */
export async function dropMember(workspaceId: string, userId: string): Promise<void> {
  const groupIds = groupsIn(workspaceId)
    .map((g) => g.id)
    .filter((id) => groupMembers.get(id)?.has(userId))
  const folderIds = foldersIn(workspaceId).map((f) => f.id)
  await accessWrite(
    db.transaction(async (tx) => {
      if (groupIds.length)
        await tx
          .delete(t.userGroupMembers)
          .where(and(inArray(t.userGroupMembers.groupId, groupIds), eq(t.userGroupMembers.userId, userId)))
      if (folderIds.length)
        await tx
          .delete(t.folderGrants)
          .where(
            and(
              inArray(t.folderGrants.folderId, folderIds),
              eq(t.folderGrants.principalType, 'user'),
              eq(t.folderGrants.principalId, userId),
            ),
          )
      await tx
        .update(t.canvases)
        .set({ pendingActorRevoke: nanoid() })
        .where(and(eq(t.canvases.workspaceId, workspaceId), eq(t.canvases.frameStore, 'actor')))
      await tx
        .delete(t.workspaceMembers)
        .where(and(eq(t.workspaceMembers.workspaceId, workspaceId), eq(t.workspaceMembers.userId, userId)))
    }),
  )
  for (const id of groupIds) unindexMember(id, userId)
  for (const id of folderIds) grants.get(id)?.delete(grantKey('user', userId))
}

/** A workspace was deleted: its folders, grants and groups go with it. */
export async function dropWorkspace(workspaceId: string): Promise<void> {
  const folderIds = foldersIn(workspaceId).map((f) => f.id)
  const groupIds = groupsIn(workspaceId).map((g) => g.id)
  for (const id of folderIds) {
    folderRecords.delete(id)
    grants.delete(id)
  }
  for (const id of groupIds) {
    for (const userId of groupMemberIds(id)) unindexMember(id, userId)
    groupMembers.delete(id)
    groupRecords.delete(id)
  }
  await db.transaction(async (tx) => {
    if (folderIds.length) await tx.delete(t.folderGrants).where(inArray(t.folderGrants.folderId, folderIds))
    await tx.delete(t.folders).where(eq(t.folders.workspaceId, workspaceId))
    if (groupIds.length) await tx.delete(t.userGroupMembers).where(inArray(t.userGroupMembers.groupId, groupIds))
    await tx.delete(t.userGroups).where(eq(t.userGroups.workspaceId, workspaceId))
  })
}
