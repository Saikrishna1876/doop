import { readFileSync } from 'node:fs'
import path from 'node:path'
import type { SqlDatabase } from '../actors/actor-db/rows.ts'

/* A SQLite with a canvas actor's tables, for tests that run the actor's stores in this
   process. It is Node's own (`node:sqlite`, Node 22.13 and later without a flag), behind the
   `exec` an actor's database has. A Node without it gives no database: such a test skips
   itself with `sqliteUnavailable` as its reason rather than fail on the runner's image, and
   CI's actor job, whose Node is pinned to one that has it, runs these files too
   (.github/workflows/ci.yml), so they cannot quietly stop running. */

type Sqlite = new (file: string) => {
  close(): void
  exec(sql: string): void
  prepare(sql: string): { all(...bindings: (string | number | null)[]): unknown[] }
}

/* named through a variable: the repo's Node types predate the module */
const sqliteModule = 'node:sqlite'
const DatabaseSync = await import(/* @vite-ignore */ sqliteModule).then(
  (module: { DatabaseSync: Sqlite }) => module.DatabaseSync,
  () => undefined,
)

/** Why there is no database here, or undefined when there is one. */
export const sqliteUnavailable = DatabaseSync
  ? undefined
  : `node:sqlite is not in this Node (${process.version}): the actor's stores are tested where it is`

const MIGRATIONS = path.join(process.cwd(), 'actors/actor-db/migrations')

/** An empty SQLite with the actor's tables, as the actor's migrations make them. */
export function actorDatabase(file = ':memory:') {
  const sqlite = openActorDatabase(file)
  const journal = JSON.parse(readFileSync(path.join(MIGRATIONS, 'meta/_journal.json'), 'utf8')) as {
    entries: { tag: string }[]
  }
  for (const { tag } of journal.entries) {
    const sql = readFileSync(path.join(MIGRATIONS, `${tag}.sql`), 'utf8')
    for (const statement of sql.split('--> statement-breakpoint')) if (statement.trim()) sqlite.exec(statement)
  }
  return sqlite
}

/** Reopen an existing file without running the migrations again. */
export function openActorDatabase(file: string): SqlDatabase & { close(): void } {
  if (!DatabaseSync) throw new Error(sqliteUnavailable)
  const sqlite = new DatabaseSync(file)
  return {
    close: () => sqlite.close(),
    exec: <Row extends object>(sql: string, ...bindings: (string | number | null)[]) =>
      sqlite.prepare(sql).all(...bindings) as Row[],
  }
}

/** A database that notes what is asked of it, and fails any statement `failing` matches. */
export function watched(db: SqlDatabase, failing?: (sql: string) => boolean) {
  const asked: string[] = []
  const watching: SqlDatabase = {
    exec: (sql, ...bindings) => {
      asked.push(sql)
      if (failing?.(sql)) throw new Error('disk I/O error')
      return db.exec(sql, ...bindings)
    },
  }
  return { db: watching, asked, count: (part: string) => asked.filter((sql) => sql.includes(part)).length }
}
