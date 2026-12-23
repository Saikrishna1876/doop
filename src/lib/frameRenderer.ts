import type { ReferenceChange } from '../../shared/componentPropertyCommand'
import type { WorkerFallback } from '../../shared/frameViews'
import type { WireComponentDef } from '../../shared/components'

export type RenderInput = { frameId: string; source: string; digest: string; reference?: ReferenceChange }
export type RenderBatch = { job: number; definitions?: readonly WireComponentDef[]; inputs: readonly RenderInput[] }
type Answer = { job: number; results: (string | null)[] }

// A room serializes its reads, so there is never more than one worker
// batch waiting behind a pan. A cancelled parse must release the thread.
export class FrameRenderer {
  private worker?: Worker
  private sent?: readonly WireComponentDef[]
  private job = 0
  private interrupt?: () => void

  stop() {
    this.interrupt?.()
    this.worker?.terminate()
    this.worker = undefined
    this.sent = undefined
  }

  render(
    inputs: readonly RenderInput[],
    definitions: readonly WireComponentDef[],
    signal: AbortSignal,
    onFailure?: (reason: WorkerFallback) => void,
  ): Promise<(string | null)[]> {
    if (this.interrupt) this.stop()
    const missed = () => inputs.map(() => null)
    if (!inputs.length || signal.aborted) return Promise.resolve(missed())
    const job = ++this.job
    return new Promise((resolve) => {
      let settled = false
      const finish = (results?: Answer['results']) => {
        if (settled) return
        settled = true
        clearTimeout(deadline)
        signal.removeEventListener('abort', cancel)
        this.interrupt = undefined
        if (!results) this.stop()
        else if (this.worker) {
          this.worker.onmessage = null
          this.worker.onerror = null
          this.worker.onmessageerror = null
        }
        resolve(results ?? missed())
      }
      const cancel = () => finish()
      const fail = (reason: WorkerFallback) => {
        if (settled) return
        finish()
        onFailure?.(reason)
      }
      const crash = () => fail('worker-error')
      const deadline = setTimeout(() => fail('worker-timeout'), 4000)
      this.interrupt = cancel
      signal.addEventListener('abort', cancel, { once: true })
      try {
        const worker = (this.worker ??= new Worker(new URL('./frameRender.worker.ts', import.meta.url), {
          type: 'module',
        }))
        worker.onmessage = ({ data }: MessageEvent<Answer>) => {
          if (data?.job !== job) return
          if (
            !Array.isArray(data.results) ||
            data.results.length !== inputs.length ||
            data.results.some((item) => item !== null && typeof item !== 'string')
          )
            return crash()
          finish(data.results)
        }
        worker.onmessageerror = crash
        worker.onerror = crash
        worker.postMessage({ job, inputs, ...(this.sent === definitions ? {} : { definitions }) } satisfies RenderBatch)
        this.sent = definitions
      } catch {
        crash()
      }
    })
  }
}
