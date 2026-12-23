#!/usr/bin/env node
/**
 * `bun run teardown`: run in a core WORKTREE before removing it (`git worktree remove <path>`).
 *
 * Removes the add-on worktree at addons/ from the shared add-on clone, then deletes its local
 * branch if nothing was committed on it that isn't on the add-on's remote. Refuses when addons/
 * has uncommitted changes (pass --force to drop them), and keeps a branch with unpushed commits.
 *
 * A detached worktree with unpushed commits must be switched to a local branch first.
 * In the main checkout addons/ is the shared clone itself; teardown leaves it alone.
 *
 * Forgot to run it? Removing the core worktree still works (addons/ is gitignored),
 * and the next `bun run setup` in any worktree prunes the stale entry; the local branch stays until
 * you delete it.
 */
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { git, gitOk } from './addons-git.mjs'

const root = resolve(
  process.argv.find((a, i) => i > 1 && !a.startsWith('--')) ?? fileURLToPath(new URL('..', import.meta.url)),
)
const force = process.argv.includes('--force')
const dir = join(root, 'addons')

if (!existsSync(join(dir, '.git'))) {
  console.log('addons: nothing at addons/, nothing to tear down')
  process.exit(0)
}
const gitDir = resolve(git(['rev-parse', '--path-format=absolute', '--git-dir'], dir).trim())
const common = resolve(git(['rev-parse', '--path-format=absolute', '--git-common-dir'], dir).trim())
if (gitDir === common) {
  console.log('addons: addons/ here is the shared add-on clone (main checkout); leaving it')
  process.exit(0)
}
const shared = dirname(common)

if (!force && git(['status', '--porcelain'], dir).trim()) {
  console.error('addons: addons/ has uncommitted changes; commit or push them, or pass --force to drop them')
  process.exit(1)
}
const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], dir).trim()
const unpushed = git(['log', '--oneline', 'HEAD', '--not', '--remotes'], dir).trim()
if (branch === 'HEAD' && unpushed) {
  console.error('addons: detached HEAD has unpushed commits. Run git -C addons switch -c <branch> before teardown.')
  process.exit(1)
}

git(['worktree', 'remove', ...(force ? ['--force'] : []), dir], shared)
console.log(`addons: removed the add-on worktree at ${dir}`)

execFileSync(process.execPath, [join(root, 'scripts/register-addons.mjs')])
if (branch === 'HEAD') process.exit(0)
if (unpushed) {
  console.log(`addons: kept local add-on branch ${branch}: it has commits that are on no remote:\n${unpushed}`)
} else if (gitOk(['branch', '-D', branch], shared)) {
  console.log(`addons: deleted local add-on branch ${branch} (nothing on it that the remote doesn't have)`)
}
