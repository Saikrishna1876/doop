import { existsSync } from 'node:fs'
import path from 'node:path'
import { expect, it } from 'vitest'
import { startServer } from './harness.ts'

it('closes the embedded database on graceful shutdown', async () => {
  const server = await startServer()
  const pidFile = path.join(server.dataDir, 'data', 'pg', 'postmaster.pid')

  try {
    expect(existsSync(pidFile)).toBe(true)
    await server.stop({ keepData: true })
    expect(existsSync(pidFile)).toBe(false)
  } finally {
    await server.stop()
  }
}, 60_000)
