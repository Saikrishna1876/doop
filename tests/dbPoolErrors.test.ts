import { EventEmitter } from 'node:events'
import { expect, it, vi } from 'vitest'

/**
 * Postgres restarting drops the pool's idle connections, and the pool emits each as an 'error'.
 * An 'error' event nobody listens to throws, which would take the server down with the database;
 * the server reports it instead and carries on.
 */

const pool = vi.hoisted(() => ({ client: undefined as EventEmitter | undefined }))
const reportError = vi.hoisted(() => vi.fn())

vi.mock('../server/env.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../server/env.ts')>()
  return { ...original, env: { ...original.env, DATABASE_URL: 'postgres://db.test/doop' } }
})
vi.mock('drizzle-orm/node-postgres', () => ({
  drizzle: () => {
    pool.client = new EventEmitter()
    return { $client: pool.client }
  },
}))
vi.mock('../server/db/upgradeLegacyJournal.ts', () => ({ upgradeLegacyJournal: async () => {} }))
vi.mock('drizzle-orm/node-postgres/migrator', () => ({ migrate: async () => {} }))
vi.mock('../server/errorReports.ts', () => ({ reportError }))

it('reports a dropped idle connection instead of exiting', async () => {
  const { initDb } = await import('../server/db/index.ts')
  await initDb()
  const dropped = new Error('terminating connection due to administrator command')
  expect(() => pool.client!.emit('error', dropped)).not.toThrow()
  expect(reportError).toHaveBeenCalledWith(dropped, { where: 'db.pool' })
})
