import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A write that changes folder access is saved before memory changes
 * (server/folders.ts): when the database refuses it, nothing changes, so a
 * restart cannot bring back what the admin was told was gone.
 */

/* The database as a switch: every query resolves, or every one is refused. */
const database = vi.hoisted(() => {
  const state = { refuse: false }
  const settle = () => (state.refuse ? Promise.reject(new Error('database refused')) : Promise.resolve([]))
  type Then = (ok: (value: unknown) => unknown, fail: (error: unknown) => unknown) => Promise<unknown>
  /* any chain of builder calls (update().set().where()) is a query that settles when awaited */
  const query = (): unknown =>
    new Proxy(() => {}, {
      get: (_, key) => (key === 'then' ? (((ok, fail) => settle().then(ok, fail)) satisfies Then) : query),
    })
  const db = {
    select: query,
    insert: query,
    update: query,
    delete: query,
    transaction: (work: (tx: unknown) => Promise<unknown>) => work(db),
  }
  return { state, db }
})

vi.mock('../server/db/index.ts', () => ({ db: database.db }))

const folders = await import('../server/folders.ts')
const persist = await import('../server/db/persist.ts')
const { AccessNotSaved } = await import('../server/accessReads.ts')

describe('folder writes that take access away', () => {
  beforeEach(() => {
    database.state.refuse = false
  })

  async function sharedWithExec() {
    const folder = await folders.createFolder('ws', 'Board', null, 'admin')
    const group = await folders.createGroup('ws', 'Exec', 'admin')
    await folders.addGroupMember(group, 'exec', 'admin')
    await folders.setGrant(folder, { principalType: 'group', principalId: group.id }, 'edit', 'admin')
    await folders.setGrant(folder, { principalType: 'user', principalId: 'cfo' }, 'approve', 'admin')
    return { folder, group }
  }

  it('change nothing when the database refuses them', async () => {
    const { folder, group } = await sharedWithExec()
    database.state.refuse = true

    await expect(folders.setFolderAccess(folder, 'none')).rejects.toThrow(AccessNotSaved)
    await expect(folders.setGrant(folder, { principalType: 'user', principalId: 'cfo' }, null, 'a')).rejects.toThrow()
    await expect(folders.setGrant(folder, { principalType: 'user', principalId: 'cfo' }, 'view', 'a')).rejects.toThrow()
    await expect(folders.removeGroupMember(group, 'exec')).rejects.toThrow()
    await expect(folders.deleteGroup(group)).rejects.toThrow()

    expect(folder.access).toBe('edit')
    expect(folders.grantedRole(folder.id, 'cfo')).toBe('approve')
    expect(folders.grantedRole(folder.id, 'exec')).toBe('edit')
    expect(folders.groupMemberIds(group.id)).toEqual(['exec'])
    expect(folders.getGroup(group.id)).toBe(group)
  })

  it('take effect once the database has them', async () => {
    const { folder, group } = await sharedWithExec()

    await folders.setFolderAccess(folder, 'none')
    await folders.setGrant(folder, { principalType: 'user', principalId: 'cfo' }, null, 'admin')
    expect(await folders.removeGroupMember(group, 'exec')).toBe(true)
    expect(await folders.removeGroupMember(group, 'exec')).toBe(false)
    await folders.deleteGroup(group)

    expect(folder.access).toBe('none')
    expect(folders.grantsOn(folder.id)).toEqual([])
    expect(folders.getGroup(group.id)).toBeUndefined()
  })
})

/* A rename takes effect in memory at once and is written behind the commit, unawaited
   (server/folders.ts `renameFolder`). Written through `swallow` in db/persist.ts it joins the
   writes a shutdown drains; a module-local copy would leave it to the process exit. */
describe('a rename nobody awaits', () => {
  it('is a background write the shutdown waits for', async () => {
    const folder = await folders.createFolder('ws', 'Board', null, 'admin')
    const group = await folders.createGroup('ws', 'Exec', 'admin')
    const before = persist.pendingWrites().background

    folders.renameFolder(folder, 'Plans')
    folders.renameGroup(group, 'Council')

    expect(folder.name).toBe('Plans')
    /* both sit in the set the shutdown drains: a module-local copy would leave it at zero */
    expect(persist.pendingWrites().background).toBe(before + 2)
  })
})
