import { create } from 'zustand'

/** Includes queued editor drafts and requests in flight, across all controls. */
export const useFrameSaves = create<{ pending: Record<string, number> }>(() => ({ pending: {} }))

/** Resolves once none of the frame's saves is queued or in flight, and what they were answered is on screen. */
export function whenFrameSaved(frameId: string): Promise<void> {
  if (!useFrameSaves.getState().pending[frameId]) return Promise.resolve()
  return new Promise((resolve) => {
    const stop = useFrameSaves.subscribe(({ pending }) => {
      if (pending[frameId]) return
      stop()
      /* whoever sent the last one has its answer next */
      setTimeout(resolve)
    })
  })
}

export function beginFrameSave(frameId: string): () => void {
  useFrameSaves.setState(({ pending }) => ({ pending: { ...pending, [frameId]: (pending[frameId] ?? 0) + 1 } }))
  let finished = false
  return () => {
    if (finished) return
    finished = true
    useFrameSaves.setState(({ pending }) => {
      const next = { ...pending }
      if ((next[frameId] ?? 0) > 1) next[frameId] = next[frameId]! - 1
      else delete next[frameId]
      return { pending: next }
    })
  }
}
