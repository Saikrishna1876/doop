import { mayRestyle, restyledHtml, type RenameStep, type RestyleSource } from '../shared/tokenCommands.ts'

export interface RestylePass {
  steps: readonly RenameStep[]
  source: RestyleSource
}

export default function restyle({ passes, frames }: { passes: RestylePass[]; frames: string[] }) {
  const started = performance.now()
  const changes = passes.map(({ steps, source }) => {
    const renames = steps.map((step) => step.rename)
    return frames.map((html, i) => {
      if (source.leanFrames && !mayRestyle(html, renames, source.supplies)) return null
      const next = restyledHtml(html, steps, source)
      if (next !== null) frames[i] = next
      return next
    })
  })
  return { changes, restyleMs: performance.now() - started }
}
