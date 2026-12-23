import { sql } from 'drizzle-orm'
import { readMigrationFiles } from 'drizzle-orm/migrator'
import type { Db } from './index.ts'

/* Drizzle decides what to skip by the newest applied timestamp. Older installations used a
   different order, so that comparison alone can miss columns or repeat a CREATE TABLE.
   For each migration that moved, this is when its SQL shipped in the earlier journal.
   Migrations introduced since then have no counterpart. */
const ACTORS = 1797577083127
const VISITOR_GRANTS = 1797578052274
const legacyTime: Partial<Record<number, number>> = {
  19: Infinity,
  44: Infinity,
  45: Infinity,
  46: 1793762567006,
  49: 1794352711304,
  50: 1794106479747,
  51: 1794299332162,
  52: 1794347436684,
  59: ACTORS,
  61: 1796693736675,
  62: 1795256824668,
  63: 1795256825668,
  64: Infinity,
  65: 1795256826668,
  66: 1795256886668,
  67: 1794975071415,
  69: 1796690490081,
  70: 1796677476496,
  71: 1796164926336,
  72: 1796678473602,
  73: 1796696237841,
  74: 1796250113560,
  75: 1796293126019,
  76: ACTORS,
  77: ACTORS,
  78: ACTORS,
  79: 1797032518843,
  80: ACTORS,
  81: ACTORS,
  82: ACTORS,
  84: ACTORS,
  85: ACTORS,
  86: ACTORS,
  87: ACTORS,
}

/** Bring the original journal up to 0088 in one transaction. Fresh databases and any
 *  later migrations use the standard Drizzle migrator. Never remove pinned frames (0083). */
export async function upgradeLegacyJournal(db: Db, migrationsFolder: string): Promise<void> {
  // Only an older schema can hold pins without both the account questionnaire and visitor grants.
  const { rows } = await db.execute(sql`
    SELECT to_regclass('public.memory_references') IS NOT NULL AND (
      to_regclass('public.actor_ticket_holders') IS NULL OR to_regclass('public.onboarding_profiles') IS NULL
    ) AS legacy
  `)
  if (!rows[0]?.legacy) return

  const migrations = readMigrationFiles({ migrationsFolder })
  const refresh = migrations[19]!.folderMillis
  const reconciled = migrations[88]!.folderMillis
  await db.transaction(async (tx) => {
    // Pre-Drizzle installs can also have pins. Use the same journal Drizzle would create.
    await tx.execute(sql`CREATE SCHEMA IF NOT EXISTS drizzle`)
    await tx.execute(sql`CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
      id SERIAL PRIMARY KEY, hash text NOT NULL, created_at bigint
    )`)
    await tx.execute(sql`LOCK TABLE drizzle.__drizzle_migrations IN EXCLUSIVE MODE`)
    const { rows: history } = await tx.execute(sql`
      SELECT max(created_at) AS latest, bool_or(created_at = ${refresh}) AS has_refresh
      FROM drizzle.__drizzle_migrations
    `)
    const last = Number(history[0]?.latest)
    const reordered = !history[0]?.has_refresh
    if (reordered && last > VISITOR_GRANTS)
      throw new Error('Unrecognized migration history. Refusing to skip an unknown database upgrade.')
    if (last >= reconciled) return
    for (const [i, migration] of migrations.entries()) {
      if (migration.folderMillis > reconciled) break
      if (i === 83) continue
      const { folderMillis, hash } = migration
      let statements = migration.sql
      if (reordered && i === 47) {
        // Runner selection, multiple accounts and feedback used to ship separately.
        if (last >= 1793932055532) continue
        if (last >= 1793924448927) statements = statements.slice(5)
        else if (last >= 1793826097552) statements = statements.slice(1)
      } else if (last >= (reordered ? (legacyTime[i] ?? folderMillis) : folderMillis)) continue
      for (const statement of statements) await tx.execute(sql.raw(statement))
      await tx.execute(
        sql`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES (${hash}, ${folderMillis})`,
      )
    }
  })
}
