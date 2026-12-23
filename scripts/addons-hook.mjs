#!/usr/bin/env node
// Runs an add-on build hook when an add-on is checked out at addons/ (no-op otherwise).
// Usage: node scripts/addons-hook.mjs build   -> runs the add-on's "doop:build" script
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'

const hook = process.argv[2]
const pkg = new URL('../addons/package.json', import.meta.url)
if (!existsSync(pkg)) {
  const assets = new URL('../public/', import.meta.url)
  if (hook === 'build' && existsSync(assets)) {
    const stale = readdirSync(assets).find((dir) => dir.endsWith('-plugin') || dir === 'optional')
    if (stale) throw Error('Remove leftover add-on output in public/' + stale + ' before a standalone build')
  }
  process.exit(0)
}
const scripts = JSON.parse(readFileSync(pkg, 'utf8')).scripts ?? {}
const script = scripts[`doop:${hook}`]
if (!script) process.exit(0)
console.log(`add-on hook doop:${hook}: ${script}`)
const r = spawnSync(script, { cwd: new URL('../addons/', import.meta.url), shell: true, stdio: 'inherit' })
process.exit(r.status ?? 1)
