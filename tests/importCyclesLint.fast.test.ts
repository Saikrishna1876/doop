import { rm } from 'node:fs/promises'
import path from 'node:path'
import { expect, it } from 'vitest'
import { lint, scratchRepo } from './lintHarness.ts'

it('rejects circular runtime imports while allowing a type-only dependency back to the caller', async () => {
  const layers = ['src', 'server', 'shared', 'actors']
  const probes: [string, string][] = []
  for (const layer of layers) {
    const ext = layer === 'src' ? '.tsx' : '.ts'
    const suffix = layer === 'src' ? '' : ext
    probes.push(
      [`${layer}/entry${ext}`, `export { run } from './feature${suffix}'\nexport const value = 1`],
      [`${layer}/feature${ext}`, `import { value } from './entry${suffix}'\nexport const run = () => value`],
      [`${layer}/a${ext}`, `import { b } from './b${suffix}'\nexport type A = number\nexport const a = b`],
      [`${layer}/b${ext}`, `import type { A } from './a${suffix}'\nexport const b: A = 1`],
    )
  }
  const scratch = await scratchRepo(probes)
  try {
    const cycles = lint(path.join(scratch, 'repo')).filter((d) => d.code === 'import(no-cycle)')
    expect(new Set(cycles.map((d) => d.filename.split('/')[0]))).toEqual(new Set(layers))
    for (const cycle of cycles) expect(cycle.filename).toMatch(/\/(entry|feature)\.tsx?$/)
  } finally {
    await rm(scratch, { recursive: true, force: true })
  }
})
