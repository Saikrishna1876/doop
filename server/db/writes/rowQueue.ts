import { reportError } from '../../errorReports.ts'
import { WRITE_RETRIES_MS, noteFailedWrite, pause, swallow } from './lifecycle.ts'
import { getTableName } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'

/*
 * Background row writes. Memory has the change already; the row follows, and nobody awaits it.
 * Writes to one row (one table, one key) run one at a time, in the order they were made: two
 * quick saves of a task could otherwise race on the pool and leave the older one in the table.
 * A write that fails is tried again after each of WRITE_RETRIES_MS (a shutdown cuts the
 * waits short) before the row's next write runs, so a retry never lands over a newer state.
 * Each queued write carries its canvas, so deleting a canvas can wait for its rows' writes
 * instead of having one put a row back afterwards.
 */
interface QueuedWrite {
  canvasId: string | undefined
  write: Promise<unknown>
}

const rowWrites = new Map<string, QueuedWrite>()

/** Write a row in the background: after the earlier writes queued for the same row, retried
 *  when it fails. `id` names the row within its table. */
export function queueRowWrite(table: PgTable, id: string, canvasId: string | undefined, write: () => Promise<unknown>) {
  const name = getTableName(table)
  swallow(inRowOrder(table, id, canvasId, () => writeRow(name, id, canvasId, write)))
}

/** Rows whose last background write was given up (`table\0id` -> its canvas): memory holds what
 *  the row lacks, until a later write of it lands. */
const rowsUnfiled = new Map<string, string | undefined>()

/** Run `write` in the row's order: after the writes queued for it so far, before later ones.
 *  Its result is the caller's, a failure included; the row's next write runs either way. An
 *  awaited write (a page copy, a comment that must land) goes through here once, not retried. */
export function inRowOrder<T>(
  table: PgTable,
  id: string,
  canvasId: string | undefined,
  write: () => Promise<T>,
): Promise<T> {
  const key = rowKey(table, id)
  const result = (rowWrites.get(key)?.write ?? Promise.resolve()).then(write)
  const settled = result.then(
    () => undefined,
    () => undefined,
  )
  rowWrites.set(key, { canvasId, write: settled })
  void settled.finally(() => rowWrites.get(key)?.write === settled && rowWrites.delete(key))
  return result
}

async function writeRow(table: string, id: string, canvasId: string | undefined, write: () => Promise<unknown>) {
  const key = `${table}\0${id}`
  for (let attempt = 0; ; attempt++) {
    try {
      await write()
      rowsUnfiled.delete(key)
      return
    } catch (error) {
      const wait = WRITE_RETRIES_MS[attempt]
      noteFailedWrite(table, wait === undefined)
      if (wait === undefined) {
        console.error(`[db] ${table} write failed for good: ${id}`)
        reportError(error, { where: `db.${table}.write_lost`, canvasId })
        rowsUnfiled.set(key, canvasId)
        return
      }
      console.error(`[db] ${table} write failed, retrying in ${wait}ms: ${id}`, error)
      await pause(wait)
    }
  }
}

/** Settles once every row write queued so far for this canvas (in `table`, or any) has, its
 *  retries included. */
export function pendingRowWrites(canvasId: string, table?: PgTable): Promise<unknown> {
  const prefix = table ? rowKey(table, '') : ''
  return Promise.allSettled(
    [...rowWrites].filter(([key, q]) => q.canvasId === canvasId && key.startsWith(prefix)).map(([, q]) => q.write),
  )
}

function rowKey(table: PgTable, id: string) {
  return `${getTableName(table)}\0${id}`
}

export function rowCanvas(table: PgTable, id: string) {
  const key = rowKey(table, id)
  return rowWrites.get(key)?.canvasId ?? rowsUnfiled.get(key)
}

export function pendingRow(table: PgTable, id: string) {
  return rowWrites.get(rowKey(table, id))?.write
}

export function markRowSaved(table: PgTable, id: string) {
  rowsUnfiled.delete(rowKey(table, id))
}

/** Both queued and abandoned writes keep the canvas resident. */
export function hasRowWrites(canvasId: string, ...tables: PgTable[]) {
  const prefixes = tables.map((table) => rowKey(table, ''))
  const matches = (key: string) => !prefixes.length || prefixes.some((prefix) => key.startsWith(prefix))
  for (const [key, queued] of rowWrites) if (queued.canvasId === canvasId && matches(key)) return true
  for (const [key, lost] of rowsUnfiled) if (lost === canvasId && matches(key)) return true
  return false
}

export function lostRowIds(canvasId: string, table: PgTable) {
  const prefix = rowKey(table, '')
  const ids: string[] = []
  for (const [key, lost] of rowsUnfiled) {
    if (lost === canvasId && key.startsWith(prefix)) ids.push(key.slice(prefix.length))
  }
  return ids
}
