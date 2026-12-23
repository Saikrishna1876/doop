import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import { setEngineParsers } from '../../shared/componentEngine'
import type { ComponentDef } from '../../shared/components'
import { maxFrameViewBytes, maxWorkerSourceChars } from '../../shared/frameViews'
import { wakingHtml } from '../../shared/frameWake'
import { parseBudget } from '../../shared/parseBudget'
import { RenderCache } from '../../shared/renderCache'
import type { RenderBatch, RenderInput } from './frameRenderer'

const budget = parseBudget({ maxChars: 4 * 1024 * 1024, maxMs: 750 })
setEngineParsers(budget.parsers)
// The digest names the expansion, excluding the stylesheet composed by the
// editor. Revisions with identical markup can reuse a result across frames.
const cache = new RenderCache<string>(8 * 1024 * 1024, 256)
let definitions: ComponentDef[] = []

// For an edit the input is the browser's existing expanded frame. Render
// only the changed placement, then verify the entire result as on a read.
function render({ source, frameId, reference }: RenderInput, remaining: number) {
  const wake = (text: string) =>
    wakingHtml(text, definitions, frameId, undefined, () => {}, { maxExpansionChars: remaining })
  if (!reference) return wake(source)
  const before = wake(reference.before)
  const start = source.indexOf(before)
  if (!before || start < 0 || source.lastIndexOf(before) !== start) throw new Error('Unmatched reference')
  const after = wake(reference.after)
  return source.slice(0, start) + after + source.slice(start + before.length)
}

function expand(input: RenderInput, remaining: number) {
  const { digest, source, reference } = input
  if (!/^[0-9a-f]{64}$/.test(digest) || source.length > (reference ? maxFrameViewBytes : maxWorkerSourceChars))
    return null
  try {
    return cache.read(digest, () =>
      budget.run(() => {
        const html = render(input, remaining)
        if (html.length > remaining) throw new Error('Oversized expansion')
        const bytes = new DataView(new ArrayBuffer(html.length * 2))
        for (let i = 0; i < html.length; i++) bytes.setUint16(i * 2, html.charCodeAt(i), true)
        if (bytesToHex(sha256(new Uint8Array(bytes.buffer))) !== digest) throw new Error('Different expansion')
        return html
      }),
    )
  } catch {
    // Unknown, incompatible or stale definitions must not become editable.
    return null
  }
}

self.onmessage = ({ data }: MessageEvent<RenderBatch>) => {
  if (data.definitions) definitions = data.definitions.map((def) => ({ ...def, history: [] }))
  let remaining = maxFrameViewBytes
  const results = data.inputs.map((input) => {
    if (remaining <= 0) return null
    const html = expand(input, remaining)
    remaining -= html?.length ?? 0
    return remaining < 0 ? null : html
  })
  self.postMessage({ job: data.job, results })
}
