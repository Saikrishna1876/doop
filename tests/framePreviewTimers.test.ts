import { expect, it, vi } from 'vitest'

it('limits preview drawing without delaying editing, runtime work, or cancellation', async () => {
  const pending = new Map<number, FrameRequestCallback>()
  const timeouts = new Map<number, () => void>()
  let nextId = 0
  const browser = {
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      pending.set(++nextId, callback)
      return nextId
    },
    cancelAnimationFrame: (id: number) => {
      pending.delete(id)
    },
    setTimeout: (callback: () => void) => {
      timeouts.set(++nextId, callback)
      return nextId
    },
    clearTimeout: (id: number) => {
      timeouts.delete(id)
    },
  }
  const refresh = (timestamp: number) => {
    for (const callback of [...timeouts.values()]) callback()
    for (const id of [...pending.keys()]) {
      const callback = pending.get(id)
      pending.delete(id)
      callback?.(timestamp)
    }
  }

  vi.stubGlobal('window', browser)
  try {
    const timers = await import('../src/frame-runtime/timers')
    let editing = false
    timers.limitPreviewAnimation(() => editing)
    const preview = vi.fn()
    const sibling = vi.fn()
    const requeued = vi.fn()
    const cancelled = vi.fn()
    const editor = vi.fn()

    browser.requestAnimationFrame((timestamp) => {
      preview(timestamp)
      browser.requestAnimationFrame(requeued)
    })
    browser.requestAnimationFrame(sibling)
    refresh(0)
    expect(preview.mock.calls).toEqual([[0]])
    expect(sibling.mock.calls).toEqual([[0]])
    refresh(0) // CEF can deliver a new callback on the previous display timestamp.
    expect(requeued).not.toHaveBeenCalled()
    browser.requestAnimationFrame(preview)
    const handle = browser.requestAnimationFrame(cancelled)
    timers.requestAnimationFrame(editor)
    refresh(1000 / 60)
    expect(preview).toHaveBeenCalledTimes(1)
    expect(editor).toHaveBeenCalledTimes(1)

    browser.cancelAnimationFrame(handle)
    refresh(5000 / 60)
    expect(preview).toHaveBeenCalledTimes(2)
    expect(requeued).toHaveBeenCalledTimes(1)
    expect(cancelled).not.toHaveBeenCalled()

    editing = true
    browser.requestAnimationFrame(preview)
    refresh(6000 / 60)
    expect(preview).toHaveBeenCalledTimes(3)

    editing = false
    timers.setActivePreview(true)
    browser.requestAnimationFrame(preview)
    refresh(7000 / 60)
    expect(preview).toHaveBeenCalledTimes(4)

    timers.setActivePreview(false)
    browser.requestAnimationFrame(preview)
    refresh(8000 / 60)
    expect(preview).toHaveBeenCalledTimes(4)
    expect(timeouts.size).toBe(1)
    timers.setActivePreview(true)
    expect(timeouts.size).toBe(0)
    refresh(9000 / 60)
    expect(preview).toHaveBeenCalledTimes(5)
  } finally {
    vi.unstubAllGlobals()
  }
})
