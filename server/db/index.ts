import { env } from '../env.ts'
import { reportError } from '../errorReports.ts'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { PGlite } from '@electric-sql/pglite'
import type { NodePgDatabase } from 'drizzle-orm/node-postgres'
import type { Pool } from 'pg'
import * as schema from './schema.ts'
import { upgradeLegacyJournal } from './upgradeLegacyJournal.ts'

/**
 * DATABASE_URL set   -> real Postgres (production: Railway/Fly managed PG)
 * DATABASE_URL unset -> PGlite, an embedded Postgres persisted to ./data/pg
 *                       (a directory from an older PGlite is upgraded first: pgliteUpgrade.ts)
 * Same dialect, same schema, same queries either way.
 *
 * Schema changes: edit schema.ts / auth-schema.ts, then `npx drizzle-kit
 * generate` — the SQL lands in ./migrations and is applied here at boot.
 * Migration 0000 doubles as a baseline: fully idempotent, so databases
 * created by the pre-migration boot DDL adopt the journal cleanly.
 */

export type Db = NodePgDatabase<typeof schema>

export let db: Db
let pgliteClient: PGlite | undefined
let pool: Pool | undefined

/** The connection pool on real Postgres, for its counters (server/memoryLog.ts); PGlite has none. */
export function dbPool(): Pool | undefined {
  return pool
}

/* resolved from this file, not process.cwd() — the server may be launched
   from anywhere (tests spawn it from a temp working directory) */
const MIGRATIONS = path.join(path.dirname(fileURLToPath(import.meta.url)), 'migrations')

export async function initDb(): Promise<void> {
  const url = env.DATABASE_URL
  if (url) {
    const { drizzle } = await import('drizzle-orm/node-postgres')
    /* a reconnect storm after a deploy runs hundreds of room joins at once, each a run of
       queries: more connections than pg's default 10 keep them from queueing for one */
    const postgres = drizzle({ connection: { connectionString: url, max: env.DATABASE_POOL_MAX }, schema })
    /* Postgres restarting or a network cut drops the pool's idle connections, and the pool
       emits each as an 'error': with no listener Node exits on it. The pool has already
       discarded the connection and opens a new one for the next query, so it is only reported. */
    postgres.$client.on('error', (error) => reportError(error, { where: 'db.pool' }))
    db = postgres
    pool = postgres.$client
    const { migrate } = await import('drizzle-orm/node-postgres/migrator')
    await upgradeLegacyJournal(db, MIGRATIONS)
    await migrate(db, { migrationsFolder: MIGRATIONS })
  } else {
    const { PGlite } = await import('@electric-sql/pglite')
    const { drizzle } = await import('drizzle-orm/pglite')
    const dir = path.join(process.cwd(), 'data', 'pg')
    /* a directory PGlite 0.5 wrote (PostgreSQL 18) is copied into a current one first, and kept */
    const { upgradePgliteDir } = await import('./pgliteUpgrade.ts')
    await upgradePgliteDir(dir)
    fs.mkdirSync(dir, { recursive: true }) // PGlite's own mkdir isn't recursive
    pgliteClient = new PGlite(dir)
    const pgliteDb = drizzle(pgliteClient, { schema })
    const { migrate } = await import('drizzle-orm/pglite/migrator')
    db = pgliteDb as unknown as Db
    await upgradeLegacyJournal(db, MIGRATIONS)
    await migrate(pgliteDb, { migrationsFolder: MIGRATIONS })
  }
}

/** Checkpoint and close the embedded database before the process exits. */
export async function closeDb(): Promise<void> {
  await pgliteClient?.close()
}
