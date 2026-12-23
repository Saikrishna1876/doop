/* `bun run bench [--scale=0.1] [--boots=3] [--fresh]`: how long people and agents wait on the server,
   and how much memory it holds, on a synthetic database. Seeds a throwaway PGlite
   database (cached in the temp directory per scale; --fresh rebuilds it), boots the real server on
   a copy of it on free ports, runs the scenarios (scenarios.ts), prints one Markdown table and exits.
   --scale (or BENCH_SCALE) controls the size of the synthetic data set.
   Not part of `bun run test` or CI. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { COMPONENT_COPIES, PROBES, scenarios, table } from './scenarios.ts'
import { copySeed, ensureSeed } from './seed.ts'
import { boots } from './server.ts'

const { values: args } = parseArgs({
  options: {
    scale: { type: 'string', default: process.env.BENCH_SCALE ?? '0.1' },
    boots: { type: 'string', default: '3' },
    fresh: { type: 'boolean', default: false },
  },
})
const scale = Number(args.scale)
if (!(scale > 0)) throw new Error(`--scale must be a positive number, not ${args.scale}`)

const started = Date.now()
const compileCache = path.join(tmpdir(), 'doop-bench-compile-cache')
mkdirSync(compileCache, { recursive: true })
const runDir = mkdtempSync(path.join(tmpdir(), 'doop-bench-run-'))
let failed = false
try {
  const seed = await ensureSeed(scale, PROBES, COMPONENT_COPIES, compileCache, args.fresh)
  copySeed(seed, runDir)
  const booted = await boots(runDir, compileCache, Math.max(1, Number(args.boots)))
  try {
    const rows = [...booted.rows, ...(await scenarios(booted.server, booted.env, seed))]
    const counts = Object.entries(seed.counts)
      .map(([name, n]) => `${n.toLocaleString('en-US')} ${name}`)
      .join(', ')
    console.log(
      `\nbench at scale ${scale}: ${counts}. Node ${process.version}, ${cpus()[0]?.model ?? 'unknown CPU'}, ${process.platform}.\n`,
    )
    console.log(table(rows))
    console.log(`\n(${((Date.now() - started) / 1000).toFixed(0)} s in all)`)
  } finally {
    await booted.server.stop({ keepData: true })
  }
} catch (error) {
  failed = true
  console.error(error instanceof Error ? (error.stack ?? error.message) : error)
} finally {
  rmSync(runDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
}
process.exit(failed ? 1 : 0)
