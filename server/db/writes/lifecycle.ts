import { reportError } from '../../errorReports.ts'

/* the writes nobody awaits, while they run: what `settleWrites` waits for */
const unawaitedWrites = new Set<Promise<unknown>>()

export function swallow(p: Promise<unknown>, where = 'db.write') {
  const write = p.catch((err: unknown) => reportError(err, { where }))
  unawaitedWrites.add(write)
  void write.finally(() => unawaitedWrites.delete(write))
}

/* the writes a caller awaits (a copy, a comment that must land before what names it), while they
   run: `settleWrites` waits for them too, since the request that started one may have gone (its
   client disconnected) while its handler still awaits the write */
const awaitedWrites = new Set<Promise<unknown>>()

export function awaited<T>(p: Promise<T>): Promise<T> {
  const settled = p.then(
    () => undefined,
    () => undefined,
  )
  awaitedWrites.add(settled)
  void settled.finally(() => awaitedWrites.delete(settled))
  return p
}

/** How long to wait before each retry of a failed component or row write. */
export const WRITE_RETRIES_MS = [500, 5_000, 30_000]

/* a retry waiting out its delay: shutdown cuts the wait short, so the write gets its last try */
const retryWaits = new Set<() => void>()
let draining = false

export const pause = (ms: number) =>
  draining
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        const wake = () => {
          clearTimeout(timer)
          retryWaits.delete(wake)
          resolve()
        }
        const timer = setTimeout(wake, ms)
        retryWaits.add(wake)
      })

/* Failed writes since boot, by table (`/healthz/store`): `failed` counts every try that
   failed, `gaveUp` the writes that failed their last try and are only in memory now. */
const writeFailures = new Map<string, { failed: number; gaveUp: number }>()

export function noteFailedWrite(table: string, gaveUp: boolean) {
  const counts = writeFailures.get(table) ?? { failed: 0, gaveUp: 0 }
  counts.failed++
  if (gaveUp) counts.gaveUp++
  writeFailures.set(table, counts)
}

/** Failed database writes since boot, by table, for `/healthz/store`. */
export function writeFailureCounts(): Record<string, { failed: number; gaveUp: number }> {
  return Object.fromEntries(writeFailures)
}

export function stopRetryDelays() {
  draining = true
  for (const wake of [...retryWaits]) wake()
}

export function writeCounts() {
  return { background: unawaitedWrites.size, awaited: awaitedWrites.size }
}

export function waitForWrites() {
  return Promise.allSettled([...unawaitedWrites, ...awaitedWrites])
}
