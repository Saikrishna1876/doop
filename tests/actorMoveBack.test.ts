import { spawnSync } from 'node:child_process'
import { expect, it } from 'vitest'

// Neither the database nor a local actor may be opened, even if a guard regresses.
function moveBack(script: string, database: string, runtime: string) {
  const result = spawnSync(process.execPath, [script, 'move-back', 'editor@example.com'], {
    encoding: 'utf8',
    env: {
      DATABASE_URL: database,
      DURABLE_ACTORS_CONTROL_PLANE_URL: runtime,
      DOOP_ACTORS_PORT: '-1',
    },
    timeout: 10_000,
  })
  expect(result.status).toBe(1)
  return result.stderr
}

it.each(['scripts/run-with-actors.mjs', 'scripts/feature-flags.ts'])(
  '%s refuses a Postgres move-back without an explicit actor endpoint',
  (script) => {
    expect(moveBack(script, 'postgres://localhost:65536/db', '')).toContain('DURABLE_ACTORS_CONTROL_PLANE_URL')
  },
)

it('still selects the local runtime for the embedded database', () => {
  expect(moveBack('scripts/run-with-actors.mjs', '', '')).toContain('DOOP_ACTORS_PORT')
})

it('rejects a whitespace-only endpoint before opening Postgres', () => {
  expect(moveBack('scripts/run-with-actors.mjs', 'postgres://localhost:65536/db', '  ')).toContain(
    'Set DURABLE_ACTORS_CONTROL_PLANE_URL',
  )
})
