import { useEffect, useEffectEvent, type RefObject } from 'react'
import { useCamera } from '../../lib/camera'

type Point = Pick<PointerEvent, 'clientX' | 'clientY'>
type CheckHover = (point: Point | null, moving: boolean) => void

/* Route camera moves to the surface under the mouse without subscribing
   every frame to the camera or dispatching synthetic pointer events. */
const surfaces = new WeakMap<Element, CheckHover>()

export function useSurfaceHover(ref: RefObject<HTMLDivElement | null>, check: CheckHover) {
  const update = useEffectEvent((point: Point | null, moving: boolean) => check(point, moving))
  useEffect(() => {
    const surface = ref.current
    if (!surface) return
    surfaces.set(surface, (point, moving) => update(point, moving))
    return () => {
      surfaces.delete(surface)
    }
  }, [ref])
}

export function useCameraHover(ref: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const stage = ref.current
    if (!stage) return
    let pointer: Point | null = null
    let surface: Element | null = null
    let checkTimer = 0
    let settleTimer = 0

    function stop() {
      if (surface) surfaces.get(surface)?.(null, false)
      window.clearTimeout(checkTimer)
      window.clearTimeout(settleTimer)
      checkTimer = 0
      pointer = null
      surface = null
    }

    function track(event: PointerEvent) {
      if (event.pointerType === 'touch') return stop()
      pointer = { clientX: event.clientX, clientY: event.clientY }
      if (!stage?.hasPointerCapture(event.pointerId) && event.target instanceof Element) {
        surface = event.target.closest('[data-frame-surface]')
      }
    }

    function check(moving: boolean) {
      checkTimer = 0
      if (!pointer) return
      const hit = document.elementFromPoint(pointer.clientX, pointer.clientY)?.closest('[data-frame-surface]')
      if (surface && surface !== hit) {
        surfaces.get(surface)?.(null, moving)
        surface = null
      }
      /* Only pick up a new frame once the camera stops. */
      if (!moving && hit && stage?.contains(hit)) surface = hit
      if (surface) surfaces.get(surface)?.(pointer, moving)
    }

    const unsubscribe = useCamera.subscribe(() => {
      if (!pointer) return
      /* Check at the hover probe cadence, outside the camera's DOM writes. */
      if (surface && !checkTimer) checkTimer = window.setTimeout(() => check(true), 40)
      window.clearTimeout(settleTimer)
      settleTimer = window.setTimeout(() => check(false), 120)
    })
    const events = new AbortController()
    const { signal } = events
    stage.addEventListener('pointermove', track, { capture: true, signal })
    stage.addEventListener('pointerdown', track, { capture: true, signal })
    stage.addEventListener('pointerleave', stop, { signal })
    stage.addEventListener('pointercancel', stop, { signal })
    window.addEventListener('blur', stop, { signal })
    return () => {
      events.abort()
      unsubscribe()
      stop()
    }
  }, [ref])
}
