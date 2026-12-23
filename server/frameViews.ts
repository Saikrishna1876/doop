import { z } from 'zod'
import {
  maxFrameViewBytes as maxSingleBytes,
  frameViewLimit,
  viewMode,
  type FrameView,
  type FrameViewPage,
  type ViewRequest,
} from '../shared/frameViews.ts'
import type { Frame } from '../shared/types.ts'
import { composeFrameHtml } from '../shared/frameCompose.ts'
import { mappedBrowserSource } from './browserSource.ts'
import type { CanvasResources } from './frameCompose.ts'
import { htmlLoaded, residentSource, residentDigest } from './frameHtml.ts'
import { env } from './env.ts'

const id = z.string().min(1).max(128)
export const viewQuery = z.strictObject({
  frameId: z
    .union([id.transform((value) => [value]), z.array(id).min(1).max(frameViewLimit)])
    .refine((ids) => new Set(ids).size === ids.length),
  mode: z.enum(['composed', 'source']).default('composed'),
  renderer: z.enum(['worker', 'server']).optional(),
  version: z
    .string()
    .regex(/^[1-9]\d{0,8}$/)
    .default('1')
    .transform(Number),
})

export function deliveryMode(request: ViewRequest) {
  return viewMode(request, env.DOOP_COMPACT_FRAME_STORAGE)
}

const maxPageBytes = 2 * 1024 * 1024

export function frameView(
  frame: Frame,
  resources: CanvasResources,
  mode: ReturnType<typeof deliveryMode>,
  streaming: boolean,
  renderer?: 'worker' | 'server',
): FrameView {
  const { id: frameId, updatedAt, rendered = 0 } = frame
  if (!htmlLoaded(frame)) return { frameId, kind: 'unavailable' }
  const stamp = { frameId, updatedAt, rendered }
  const editable = mode === 'source' && !streaming
  const source = editable && renderer !== 'server' ? residentSource(frame) : undefined
  if (source !== undefined) {
    if (!renderer) return { ...stamp, kind: 'source', source }
    const digest = residentDigest(frame)
    if (digest) return { ...stamp, kind: 'source', source, digest }
  }
  const mapped = editable && renderer === 'worker' ? mappedBrowserSource(frame, resources.components) : undefined
  if (mapped) return { ...stamp, kind: 'source', ...mapped }
  const expanded = frame.html
  if (expanded.length > maxSingleBytes) return { frameId, kind: 'too-large' }
  // Explicit browser readers can also edit ordinary or mixed documents.
  // A worker mismatch requests this exact server expansion, never a new source.
  if (editable && renderer) return { ...stamp, kind: 'expanded', html: expanded }
  const html = composeFrameHtml(expanded, resources, { partial: streaming })
  return mode === 'composed' && !streaming
    ? { ...stamp, kind: 'composed', html }
    : { ...stamp, kind: 'fallback', html, readOnly: true, ...(streaming ? { streaming: true as const } : {}) }
}

/** Results always form a prefix of the caller's priority order. Continue
 * with the unreturned IDs. One larger frame can travel on its own, up to
 * a hard limit. An over-limit item still advances the cursor. */
export function viewPage(ids: readonly string[], read: (id: string) => FrameView): FrameViewPage {
  const views: FrameView[] = []
  let bytes = Buffer.byteLength(JSON.stringify({ version: 1, views }))
  for (const frameId of ids) {
    let item = read(frameId)
    let size = Buffer.byteLength(JSON.stringify(item))
    if (size + 32 > maxSingleBytes) {
      item = { frameId, kind: 'too-large' }
      size = Buffer.byteLength(JSON.stringify(item))
    }
    bytes += size + (views.length ? 1 : 0)
    if (views.length && bytes > maxPageBytes) break
    views.push(item)
    if (bytes >= maxPageBytes) break
  }
  return { version: 1, views }
}
