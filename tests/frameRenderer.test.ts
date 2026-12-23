import { afterEach, expect, it, vi } from 'vitest'
import { FrameRenderer, type RenderBatch } from '../src/lib/frameRenderer'

class FakeWorker {
  static instances: FakeWorker[] = []
  sent: RenderBatch[] = []
  terminate = vi.fn()
  onerror?: () => void
  onmessage?: (message: unknown) => void
  constructor() {
    FakeWorker.instances.push(this)
  }
  postMessage(message: RenderBatch) {
    this.sent.push(message)
  }
  answer(index: number, html: string) {
    this.onmessage?.({ data: { job: this.sent[index]!.job, results: [html] } })
  }
}
const inputs = [{ frameId: 'a', source: 'use', digest: 'verified' }]
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
  FakeWorker.instances = []
})

it('shares definitions for a revision and drops late replies across jobs and worker restarts', async () => {
  vi.stubGlobal('Worker', FakeWorker)
  const client = new FrameRenderer()
  const def = [] as const
  const abort = new AbortController()
  const one = client.render(inputs, def, abort.signal)
  const worker = FakeWorker.instances[0]!
  worker.answer(0, 'First')
  expect(await one).toEqual(['First'])
  const two = client.render(inputs, def, abort.signal)
  expect(worker.sent[1]).not.toHaveProperty('definitions')
  worker.answer(0, 'Stale')
  worker.answer(1, 'Second')
  expect(await two).toEqual(['Second'])
  const third = client.render(inputs, [], abort.signal)
  expect(worker.sent[2]).toHaveProperty('definitions')
  abort.abort()
  worker.answer(2, 'Cancelled')
  expect(await third).toEqual([null])
  expect(worker.terminate).toHaveBeenCalledOnce()
  const last = client.render(inputs, def, new AbortController().signal)
  const restarted = FakeWorker.instances[1]!
  expect(restarted.sent[0]).toHaveProperty('definitions')
  restarted.answer(0, 'After restart')
  expect(await last).toEqual(['After restart'])
  client.stop()
})

it('returns control to the server reader after a crash, a stalled parse, or an unavailable worker', async () => {
  vi.useFakeTimers()
  vi.stubGlobal('Worker', FakeWorker)
  const client = new FrameRenderer()
  const report = vi.fn()
  const run = () => client.render(inputs, [], new AbortController().signal, report)
  const crash = run()
  FakeWorker.instances[0]!.onerror?.()
  expect(await crash).toEqual([null])
  const hung = run()
  await vi.advanceTimersByTimeAsync(4001)
  expect(await hung).toEqual([null])
  vi.stubGlobal('Worker', undefined)
  expect(await run()).toEqual([null])
  expect(report.mock.calls).toEqual([['worker-error'], ['worker-timeout'], ['worker-error']])
})
