/** Views are delivery results, never frame patches. Only an explicit
 * source reader can receive a compact document. */
export type ViewRequest = { mode: 'composed' | 'source'; version: number }
export type ViewMode = ViewRequest['mode'] | 'fallback'

export const frameViewLimit = 32
// A browser page is sized before compression. One large expansion may
// travel alone, up to the same ceiling as a server-rendered frame.
export const maxFrameViewBytes = 8 * 1024 * 1024
export const maxWorkerSourceChars = 256 * 1024

export function viewMode(request: ViewRequest, compact: boolean): ViewMode {
  if (request.version !== 1) return 'fallback'
  return request.mode === 'source' && !compact ? 'fallback' : request.mode
}

type Stamp = { frameId: string; updatedAt: number; rendered: number }

export type FrameView =
  | { frameId: string; kind: 'missing' | 'unavailable' | 'too-large' }
  | (Stamp &
      (
        | {
            kind: 'source'
            source: string
            digest?: string
            /** where the source's references stand in what it renders (shared/compactSave.ts
             *  `packSpans`): given for a frame the server takes compact saves of */
            spans?: number[]
          }
        | { kind: 'expanded'; html: string }
        | { kind: 'composed'; html: string }
        | { kind: 'fallback'; html: string; readOnly: true; streaming?: true }
      ))

export type FrameViewPage = { version: 1; views: FrameView[] }

export const workerFallbacks = ['worker-unverified', 'worker-error', 'worker-timeout'] as const
export type WorkerFallback = (typeof workerFallbacks)[number]
