import * as actions from '../actions.ts'
import type { Frame } from '../../shared/types.ts'
import { carriesHtml } from '../frameHtml.ts'
import { composedFrame } from '../frameCompose.ts'

const FRAME_HOLDERS = ['frame', 'frames', 'canvas'] as const

function isFrameWithHtml(value: object): value is Frame {
  const frame = value as Partial<Frame>
  return typeof frame.id === 'string' && typeof frame.canvasId === 'string' && carriesHtml(value as Frame)
}

/** An answer with every frame in it composed: a frame, a list of frames, or an object
 *  holding them under `frame`, `frames` or `canvas`. The answer itself when it has none. */
export function withComposedFrames(body: unknown, depth = 0): unknown {
  if (Array.isArray(body)) {
    const items: unknown[] = body.map((item) => withComposedFrames(item, depth + 1))
    return items.some((item, i) => item !== body[i]) ? items : body
  }
  if (!body || typeof body !== 'object' || depth > 3) return body
  if (isFrameWithHtml(body)) return composedFrame(body, { partial: actions.isFrameStreaming(body.id) })
  let next: Record<string, unknown> | undefined
  for (const key of FRAME_HOLDERS) {
    const held = (body as Record<string, unknown>)[key]
    if (held === undefined) continue
    const composed = withComposedFrames(held, depth + 1)
    if (composed !== held) next = { ...(next ?? (body as Record<string, unknown>)), [key]: composed }
  }
  return next ?? body
}
