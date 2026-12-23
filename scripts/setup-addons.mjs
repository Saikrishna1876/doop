#!/usr/bin/env node
/**
 * One command for a team member's checkout: `bun run setup`.
 *
 * 1. Puts the private add-on at addons/ (gitignored):
 *    - in the main checkout: clones it, on the branch with the same name as the core's branch
 *      when the add-on has one, else on main;
 *    - in a git worktree of the core (parallel agent sessions): adds a git WORKTREE of the main
 *      checkout's add-on clone at addons/. It is a real folder (Node needs that: a link would make
 *      the add-on's `../../server/...` imports point outside this worktree), it shares the clone's
 *      history (no second clone), and it has its own branch: the add-on branch named like this
 *      core worktree's branch when one exists, else a new LOCAL branch of that name started from
 *      add-on main. The new branch is never pushed by this script; if nothing is committed on it,
 *      `bun run teardown` deletes it again.
 * 2. Installs dependencies (the add-on has none of its own: they live in the core's package.json).
 *
 * With no add-on configured, setup only installs the dependencies.
 *
 * Env: DOOP_ADDONS_REPO overrides the add-on's git URL; DOOP_ADDONS_CLONE overrides the shared
 * add-on clone that worktrees come from (default: <main checkout>/addons); DOOP_ADDONS=off skips
 * step 1.
 */
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { git, gitOk, run } from './addons-git.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const dir = join(root, 'addons')
const repo =
  process.env.DOOP_ADDONS_REPO ??
  (gitOk(['config', '--get', 'doop.addonsRepo'], root) ? git(['config', '--get', 'doop.addonsRepo'], root).trim() : '')

/** This checkout's branch, or '' when HEAD is detached. */
const coreBranch = () => {
  const b = git(['rev-parse', '--abbrev-ref', 'HEAD'], root).trim()
  return b === 'HEAD' ? '' : b
}

/** The main checkout of the core when this is a linked worktree, else null. */
function mainCheckoutIfWorktree() {
  const gitDir = resolve(git(['rev-parse', '--path-format=absolute', '--git-dir'], root).trim())
  const common = resolve(git(['rev-parse', '--path-format=absolute', '--git-common-dir'], root).trim())
  return gitDir === common ? null : dirname(common)
}

function cloneInto(target, branch) {
  console.log(`addons: cloning the add-on (${branch}) into ${target}`)
  if (!repo || !gitOk(['clone', '--branch', branch, '--', repo, target], root))
    throw Error('Cannot clone the configured add-on. Check the URL and Git access.')
}

function cloneForMainCheckout() {
  const core = coreBranch()

  // ls-remote also accepts suffix matches, so compare the full ref it returned.
  const ref = `refs/heads/${core}`
  const paired =
    core &&
    core !== 'main' &&
    git(['ls-remote', '--heads', '--', repo, ref], root)
      .split(/\r?\n/)
      .some((line) => line.endsWith(`\t${ref}`))
  cloneInto(dir, paired ? core : 'main')
}

function worktreeFromSharedClone(mainCheckout) {
  const shared = process.env.DOOP_ADDONS_CLONE ?? join(mainCheckout, 'addons')
  if (!existsSync(join(shared, '.git'))) {
    cloneInto(shared, 'main') // the shared clone every worktree hangs off
  }
  // fresh remote branches, and forget worktrees whose folder is gone (a core worktree removed without teardown)
  git(['fetch', '--prune', '--quiet', 'origin'], shared)
  git(['worktree', 'prune'], shared)

  const core = coreBranch()
  let args
  let note
  if (!core || core === 'main') {
    args = ['worktree', 'add', '--detach', dir, 'origin/main']
    note = 'detached at add-on main (this core worktree has no branch of its own)'
  } else if (gitOk(['show-ref', '--verify', '--quiet', `refs/heads/${core}`], shared)) {
    args = ['worktree', 'add', dir, core]
    note = `on the existing local add-on branch ${core}`
  } else if (gitOk(['show-ref', '--verify', '--quiet', `refs/remotes/origin/${core}`], shared)) {
    args = ['worktree', 'add', '--track', '-b', core, dir, `origin/${core}`]
    note = `on add-on branch ${core} (paired with the core branch of the same name)`
  } else {
    args = ['worktree', 'add', '--no-track', '-b', core, dir, 'origin/main']
    note = `on a new local add-on branch ${core}, started from add-on main (not pushed)`
  }
  git(args, shared)
  console.log(`addons: worktree of ${shared} at addons/, ${note}`)
}

if (process.env.DOOP_ADDONS === 'off' || (!repo && !process.env.DOOP_ADDONS_CLONE)) {
  if (process.env.DOOP_ADDONS === 'off' && existsSync(join(dir, 'package.json')))
    throw Error('An add-on is already installed. Use a clean checkout for a standalone build.')
  console.log('addons: standalone build')
} else if (existsSync(dir)) {
  if (!existsSync(join(dir, '.git')) || !existsSync(join(dir, 'package.json')))
    throw Error('Expected an add-on checkout at addons/')
  const branch = git(['rev-parse', '--abbrev-ref', 'HEAD'], dir).trim()
  console.log(`addons: already at addons/ (branch ${branch}); leaving it as is`)
} else {
  const mainCheckout = mainCheckoutIfWorktree()
  if (mainCheckout) worktreeFromSharedClone(mainCheckout)
  else cloneForMainCheckout()
}

const install = run('bun', ['install', '--frozen-lockfile'], root)
process.stdout.write(install.stdout ?? '')
process.stderr.write(install.stderr ?? '')
process.exit(install.status ?? 1)
