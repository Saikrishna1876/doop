import { composeFrameHtml, type FrameResources } from '../shared/frameCompose.ts'
import type { WireCanvas, WireFrame } from '../shared/types.ts'
import { readBatchChars, type FrameDocument } from './frameSnapshot.ts'
import { documentOf } from './workerDocument.ts'

type Row = { meta: WireFrame; document: FrameDocument; partial: boolean }
type Task =
  | { job: number; start: Omit<WireCanvas, 'frames'>; compose: boolean }
  | { job: number; rows: Row[]; first: boolean }
  | { job: number; release: true }

// Send the canvas resources once. Interleaved downloads have independent
// snapshots, even if an edit lands between two batches of the same canvas.
const jobs = new Map<number, { id: string; resources?: FrameResources }>()

export default function encode(task: Task) {
  const { job } = task
  if ('release' in task) {
    jobs.delete(job)
    return
  }
  if ('start' in task) {
    const { id, tokens = [], tokenThemes = [], components = [] } = task.start
    const header = JSON.stringify(task.start)
    jobs.set(job, { id, resources: task.compose ? { components, tokens, themes: tokenThemes } : undefined })
    return { bytes: Buffer.from(header.slice(0, -1) + ',"frames":['), count: 0 }
  }

  const state = jobs.get(job)
  if (!state) throw new Error('Canvas download lost its worker snapshot')
  const parts: string[] = []
  let length = 0
  for (const { meta, document, partial } of task.rows) {
    const source = documentOf(state.id, document)
    const html = state.resources ? composeFrameHtml(source, state.resources, { partial }) : source
    const json = JSON.stringify({ ...meta, html })
    parts.push(json)
    length += json.length
    // A small reference can expand into a large document. Stop after the
    // first frame that fills the response chunk, even in a small input batch.
    if (length >= readBatchChars) break
  }
  return { bytes: Buffer.from((task.first ? '' : ',') + parts.join(',')), count: parts.length }
}
