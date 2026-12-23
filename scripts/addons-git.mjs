/** Small git helpers shared by setup-addons.mjs and teardown-addons.mjs. */
import { spawnSync } from 'node:child_process'

export const run = (cmd, args, cwd) =>
  spawnSync(cmd, args, { cwd, encoding: 'utf8', shell: process.platform === 'win32' && cmd !== 'git' })

/** Runs git and returns stdout; exits with git's message when it fails. */
export function git(args, cwd) {
  const r = run('git', args, cwd)
  if (r.status !== 0) {
    console.error(`addons: git ${args.join(' ')} failed in ${cwd}\n${r.stderr}`)
    process.exit(1)
  }
  return r.stdout
}

/** Runs git and says whether it succeeded. */
export const gitOk = (args, cwd) => run('git', args, cwd).status === 0
