import { askFrameWindow } from './frameBridge'

// Readiness only gates the transition. If a frame is busy, redraw without
// the snapshot before the whole viewport spends seconds at the old density.
const READY_TIMEOUT_MS = 500

/* Scoped transitions are available in newer Chromium. A document transition
   would capture unrelated panels and take the whole editor out of hit testing. */
type Stage = HTMLElement & Partial<Pick<Document, 'startViewTransition'>>

/** Chromium passes an iframe's own CSS zoom into its document as pixel
 *  density. Scale the box back around its top left to keep its place in the
 *  world. The iframe keeps this density while parked. */
function setDensity(frame: HTMLIFrameElement, density: number) {
  frame.style.zoom = String(density)
  frame.style.transform = density === 1 ? '' : `scale(${1 / density})`
}

/** One pending change per stage. A camera move invalidates both late replies
 *  from the old viewport and callbacks from a skipped transition. */
export function visibleFrameZoom() {
  let generation = 0
  let active: { stage: Stage; swap: ViewTransition } | undefined

  function cancel() {
    generation++
    if (active) {
      active.swap.skipTransition()
      active.stage.style.viewTransitionName = ''
    }
    active = undefined
  }

  async function settle(stage: Stage, world: HTMLElement, density: number) {
    const current = generation
    const bounds = stage.getBoundingClientRect()
    const visible = [...world.querySelectorAll<HTMLIFrameElement>('[data-frame-home] > iframe')].filter((frame) => {
      if (Number(frame.style.zoom || 1) === density) return false
      const r = frame.getBoundingClientRect()
      return (
        r.width > 0 &&
        r.height > 0 &&
        r.right > bounds.left &&
        r.left < bounds.right &&
        r.bottom > bounds.top &&
        r.top < bounds.bottom
      )
    })
    if (!visible.length) return

    function update() {
      for (const frame of visible) {
        if (world.contains(frame)) setDensity(frame, density)
      }
    }
    if (!stage.startViewTransition) return update()

    /* After a large overview Chrome can still have seconds of iframe paints
       queued. Starting a capture then can stall the editor's animation frames.
       Only ask the documents we are about to change. */
    const since = performance.timeOrigin + performance.now()
    const replies = await Promise.all(
      visible.map(async (frame) => {
        const win = frame.contentWindow
        if (!win) return null
        return askFrameWindow(win, 'doop:zoom-ready', { since, timeout: READY_TIMEOUT_MS }, READY_TIMEOUT_MS)
      }),
    )
    if (current !== generation) return
    // A throttled or unresponsive document must not block sharpening forever.
    if (replies.some((reply) => !reply)) return update()

    const swap = stage.startViewTransition(() => {
      if (current !== generation) return
      // Keep the old pixels only. The live canvas remains clickable during the hold.
      stage.style.viewTransitionName = 'none'
      update()
    })
    active = { stage, swap }
    void swap.ready.catch(() => {}) // a pan may skip the capture
    await swap.finished
    if (active?.swap === swap) {
      stage.style.viewTransitionName = ''
      active = undefined
    }
  }
  return { settle, cancel }
}
