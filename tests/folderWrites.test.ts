import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A write that changes folder access is saved before memory changes
 * (server/folders.ts): when the database refuses it, nothing changes, so a
 * restart cannot bring back what the admin was told was gone.
 */

/* The database as a switch: every query resolves, or every one is refused. */
const database = vi.hoisted(() => {
  const state = { refuse: false, pending: undefined as Promise<unknown[]> | undefined }
  const settle = () =>
    state.refuse ? Promise.reject(new Error('database refused')) : (state.pending ?? Promise.resolve([]))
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
const { AccessNotSaved } = await import('../server/accessReads.ts')

describe('folder writes that take access away', () => {
  beforeEach(() => {
    database.state.refuse = false
  })

  it('keeps shutdown pending until the database acknowledges a rename', async () => {
    const { waitForWrites } = await import('../server/db/writes/lifecycle.ts')
    const target = await folders.createFolder('ws', 'Before', null, 'admin')
    let release!: () => void
    database.state.pending = new Promise<unknown[]>((resolve) => {
      release = () => resolve([])
    })
    try {
      folders.renameFolder(target, 'After')
      const drain = waitForWrites().then(() => 'drained')
      const turn = new Promise<string>((resolve) => setImmediate(() => resolve('pending')))
      expect(await Promise.race([drain, turn])).toBe('pending')
      release()
      expect(await drain).toBe('drained')
    } finally {
      release()
      database.state.pending = undefined
    }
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
