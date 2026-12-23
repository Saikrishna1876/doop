import { swallow } from './lifecycle.ts'

/* A version write reads the newest row before it inserts, so a frame's
   deletion must queue behind its pending writes (and they behind each
   other), or a late insert could put back history the delete just removed.
   One queue per frame; deleteCanvas waits for every frame of the canvas. */
const versionWrites = new Map<string, { canvasId: string; queued: Promise<unknown> }>()

export function queueVersionWrite(frameId: string, canvasId: string, work: () => Promise<unknown>) {
  const previous = versionWrites.get(frameId)?.queued ?? Promise.resolve()
  const queued = previous.then(work, work)
  versionWrites.set(frameId, { canvasId, queued })
  swallow(queued.finally(() => versionWrites.get(frameId)?.queued === queued && versionWrites.delete(frameId)))
  return queued
}

/** Settles once every queued version write the filter picks has landed. */
export function pendingVersionWrites(pick: (frameId: string, canvasId: string) => boolean) {
  const queued = [...versionWrites].filter(([frameId, e]) => pick(frameId, e.canvasId)).map(([, e]) => e.queued)
  return Promise.allSettled(queued)
}

export const versionCount = () => versionWrites.size
export const versionCanvas = (frameId: string) => versionWrites.get(frameId)?.canvasId

export function hasVersionWrites(canvasId: string) {
  for (const queued of versionWrites.values()) if (queued.canvasId === canvasId) return true
  return false
}
