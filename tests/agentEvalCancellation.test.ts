import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { runCommand } from '../scripts/agent-eval/agents.ts'

it('stops a CLI and its child process on cancellation', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'doop-eval-'))
  const controller = new AbortController()
  // The grandchild holds the output pipe open. If only its parent is killed, the command
  // won't close until the safety timeout, when the grandchild prints "survived".
  const worker = `require('node:fs').writeFileSync('ready', 'yes')
    setTimeout(() => console.log('survived'), 8000)`
  const script = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(worker)}], {stdio:'inherit'})`
  const command = runCommand(process.execPath, ['-e', script], { dir, input: '', signal: controller.signal })
  try {
    await vi.waitFor(() => expect(existsSync(path.join(dir, 'work', 'ready'))).toBe(true), { timeout: 5000 })
    controller.abort()
    expect(await command).toEqual({ code: null, stdout: '' })
    await expect(
      runCommand(process.execPath, ['-e', 'console.log("unexpected")'], { dir, input: '', signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' })
  } finally {
    controller.abort()
    await command
    rmSync(dir, { recursive: true, force: true })
  }
}, 15_000)
