const nativeRequestFrame = window.requestAnimationFrame.bind(window)
const nativeCancelFrame = window.cancelAnimationFrame.bind(window)
const nativeSetTimeout = window.setTimeout.bind(window)
const nativeClearTimeout = window.clearTimeout.bind(window)
const previewInterval = 1000 / 12
const refreshLookahead = 1000 / 60
let activePreview = false
const waiting = new Map<number, () => void>()

export function wakePreviewAnimation(): void {
  for (const request of waiting.values()) request()
}

export function setActivePreview(active: boolean): void {
  activePreview = active
  if (active) wakePreviewAnimation()
}

export function setTimeout(handler: () => void, ms: number): number {
  return window.setTimeout(handler, ms)
}

export function clearTimeout(id: number | null | undefined): void {
  window.clearTimeout(id ?? undefined)
}

export function requestAnimationFrame(callback: FrameRequestCallback): number {
  return nativeRequestFrame(callback)
}

/* A desktop canvas can show dozens of scripts repainting at once. Let
   previews share every eligible refresh within each document. The editor's
   own measurements and the active frame use the native cadence. */
export function limitPreviewAnimation(isEditing: () => boolean): void {
  const pending = new Map<number, () => void>()
  let lastRefresh = -Infinity
  let nextPreviewFrame = -Infinity
  let previewRefresh = true

  function isPreviewRefresh(timestamp: number): boolean {
    if (timestamp !== lastRefresh) {
      lastRefresh = timestamp
      // Allow for small vsync timestamp jitter at the next eligible refresh.
      previewRefresh = timestamp + 1 >= nextPreviewFrame
      if (previewRefresh)
        nextPreviewFrame = Math.max(nextPreviewFrame + previewInterval, timestamp + previewInterval - 1)
    }
    return previewRefresh
  }

  window.requestAnimationFrame = (callback) => {
    if (typeof callback !== 'function') throw new TypeError('requestAnimationFrame needs a callback')
    // CEF can deliver a new request on the same display timestamp. Share
    // that timestamp across requests already queued, but defer any requeued
    // by those callbacks until the next preview paint.
    const requestedAfter = lastRefresh
    const run: FrameRequestCallback = (timestamp) => {
      if (activePreview || isEditing() || (timestamp !== requestedAfter && isPreviewRefresh(timestamp))) {
        pending.delete(id)
        callback(timestamp)
        return
      }
      // Sleep through skipped refreshes. Wake for the next eligible paint,
      // or as soon as someone selects or edits this frame.
      const timer = nativeSetTimeout(resume, Math.max(0, nextPreviewFrame - performance.now() - refreshLookahead))
      function resume(): void {
        nativeClearTimeout(timer)
        waiting.delete(id)
        schedule()
      }
      waiting.set(id, resume)
      pending.set(id, () => {
        nativeClearTimeout(timer)
        waiting.delete(id)
      })
    }
    function schedule(): void {
      const nativeId = nativeRequestFrame(run)
      pending.set(id, () => nativeCancelFrame(nativeId))
    }
    const id = nativeRequestFrame(run)
    pending.set(id, () => nativeCancelFrame(id))
    return id
  }

  window.cancelAnimationFrame = (handle) => {
    const id = handle >>> 0
    const cancel = pending.get(id)
    if (cancel) cancel()
    else nativeCancelFrame(id)
    pending.delete(id)
  }
}

export function cancelAnimationFrame(id: number): void {
  nativeCancelFrame(id)
}
