import { useState, useCallback, type RefObject } from 'react'
import { useStore } from '../../lib/store'
import { useCamera } from '../../lib/camera'
import { gesture } from '../../lib/gesture'
import { placeComposer } from '../../lib/composerPlacement'
import type { CanvasComposeAt } from '../CanvasComments'
import { currentPageCanvas } from '../../lib/pages'
import type { StageInsets } from '../../lib/viewFit'
import { MAX_ZOOM } from '../../lib/layoutZoom'
import { resolvePointerAction } from '../../lib/tools'
import { ZOOM_DRAG_MIN, ZOOM_TOOL_STEP, zoomAtPoint, zoomToBox } from '../../lib/zoomTool'
import { usePinch } from './usePinch'
import { usePointerGesture } from './usePointerGesture'

/* a drag that starts on the stage (pan, marquee) keeps the browser from
   selecting text in the chrome it passes over: pointer capture redirects the
   events, not the selection. Counted, since two fingers can pan at once.
   Returns the release for when the drag ends. */
let selectionLocks = 0
function lockTextSelection(): () => void {
  const root = document.documentElement
  if (selectionLocks++ === 0) {
    root.style.userSelect = 'none'
    root.style.webkitUserSelect = 'none'
    window.getSelection()?.removeAllRanges()
  }
  let released = false
  return () => {
    if (released) return
    released = true
    if (--selectionLocks > 0) return
    root.style.removeProperty('user-select')
    root.style.removeProperty('-webkit-user-select')
  }
}

export function useStageGestures(
  ref: RefObject<HTMLDivElement | null>,
  insetsRef: RefObject<StageInsets>,
  minZoom: number,
) {
  usePinch(ref, minZoom)
  const watch = usePointerGesture()
  const select = useStore((s) => s.select)
  const [pans, setPans] = useState(0)
  const [marquee, setMarquee] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
  /* where the Comment tool was clicked on empty canvas: the composer opens there */
  const [composeAt, setComposeAt] = useState<CanvasComposeAt | null>(null)
  const dismissCompose = useCallback(() => setComposeAt(null), [])
  function toWorld(clientX: number, clientY: number) {
    const rect = ref.current!.getBoundingClientRect()
    const vp = useCamera.getState().viewport
    return {
      x: (clientX - rect.left - vp.x) / vp.zoom,
      y: (clientY - rect.top - vp.y) / vp.zoom,
    }
  }

  function onPointerDown(e: React.PointerEvent) {
    const target = e.target as HTMLElement
    /* a locked frame lets the press through (framePress), and the
       stage treats it as empty canvas: a click clears, a drag marquees. So
       does a frame that failed to render (FrameFailed): no FrameView is
       there to take the press. */
    const isBackground =
      e.target === e.currentTarget ||
      target.classList.contains('world') ||
      !!target.closest('[data-frame-locked], [data-frame-failed]')
    const s = useStore.getState()
    const action = resolvePointerAction({
      tool: s.tool,
      target: isBackground ? 'background' : 'frame',
      button: e.button,
      pointerType: e.pointerType,
      spaceHeld: s.panMode,
    })
    /* a press on a frame only reaches the stage when the frame let it through
       (Hand, space held) — anything but a pan on it is the frame's own business */
    if (action === 'pan') return startPan(e, isBackground)
    if (action === 'marquee') startMarquee(e)
    if (action === 'zoom') startZoom(e)
    if (action === 'comment-canvas') {
      /* a finger that moves is a pan, a finger that lifts in place is a
         comment: the pan follows the movement, the comment checks the
         distance on release and only opens when there was none */
      if (e.pointerType === 'touch') startPan(e, isBackground)
      startCanvasComment(e)
    }
  }

  /* the Comment tool on empty canvas: a click (not a drag) opens the composer
     at that point; the pin lands there when the comment is posted. Any
     composer already open was closed by the press (CanvasComments). */
  function startCanvasComment(e: React.PointerEvent) {
    const origin = { x: e.clientX, y: e.clientY }
    const point = toWorld(e.clientX, e.clientY)
    /* the composer hangs beside the pin on whichever side keeps it on the
       visible stage (the side panel overlays the stage's right edge) */
    const rect = e.currentTarget.getBoundingClientRect()
    const placement = placeComposer(e.clientX, rect.left, rect.right - insetsRef.current.right)
    function onUp(ev: PointerEvent) {
      if (Math.abs(ev.clientX - origin.x) + Math.abs(ev.clientY - origin.y) > 3) return
      select(null)
      setComposeAt({ x: point.x, y: point.y, placement, at: Date.now() })
    }
    watch(e.pointerId, { release: onUp })
  }

  function startPan(e: React.PointerEvent, isBackground: boolean) {
    e.currentTarget.setPointerCapture(e.pointerId)
    setPans((n) => n + 1)
    const unlockSelection = lockTextSelection()
    let last = { x: e.clientX, y: e.clientY }
    let moved = false

    function onMove(ev: PointerEvent) {
      const dx = ev.clientX - last.x
      const dy = ev.clientY - last.y
      if (Math.abs(dx) + Math.abs(dy) > 2) moved = true
      last = { x: ev.clientX, y: ev.clientY }
      /* a pinch owns the viewport while it lasts; keep tracking the finger
         so the pan resumes from where it is, not from where the pinch began */
      if (gesture.pinching) return
      const vp = useCamera.getState().viewport
      useStore.getState().setViewport({ ...vp, x: vp.x + dx, y: vp.y + dy })
    }
    watch(e.pointerId, {
      move: onMove,
      cleanup() {
        setPans((n) => n - 1)
        unlockSelection()
      },
      release() {
        if (!moved && isBackground) select(null)
      },
    })
  }

  /* the Zoom tool: a click zooms in on the point (⌥ out), a drag draws a box
     (shown as the marquee) and zooms onto it on release */
  function startZoom(e: React.PointerEvent) {
    /* a second finger is a pinch, which zooms on its own */
    if (!e.isPrimary || gesture.pinching) return
    const el = e.currentTarget as HTMLElement
    el.setPointerCapture(e.pointerId)
    const unlockSelection = lockTextSelection()
    const rect = el.getBoundingClientRect()
    const origin = { x: e.clientX - rect.left, y: e.clientY - rect.top }
    let box: { x: number; y: number; width: number; height: number } | null = null

    function onMove(ev: PointerEvent) {
      /* a pinch took over: it owns the camera, and lifting a finger after
         it must not zoom again */
      if (gesture.pinching) return end()
      const x = ev.clientX - rect.left
      const y = ev.clientY - rect.top
      const width = Math.abs(x - origin.x)
      const height = Math.abs(y - origin.y)
      box =
        Math.max(width, height) >= ZOOM_DRAG_MIN
          ? { x: Math.min(x, origin.x), y: Math.min(y, origin.y), width, height }
          : null
      if (!box) return setMarquee(null)
      const vp = useCamera.getState().viewport
      setMarquee({
        x: (box.x - vp.x) / vp.zoom,
        y: (box.y - vp.y) / vp.zoom,
        width: width / vp.zoom,
        height: height / vp.zoom,
      })
    }
    const end = watch(e.pointerId, {
      move: onMove,
      escape: true,
      cleanup() {
        setMarquee(null)
        unlockSelection()
      },
      release(ev) {
        if (gesture.pinching) return
        const vp = useCamera.getState().viewport
        const limits = { min: minZoom, max: MAX_ZOOM }
        const stage = { width: el.clientWidth, height: el.clientHeight }
        useStore
          .getState()
          .setViewport(
            box
              ? zoomToBox(vp, box, stage, insetsRef.current, limits)
              : zoomAtPoint(vp, origin, ev.altKey ? 1 / ZOOM_TOOL_STEP : ZOOM_TOOL_STEP, limits),
          )
      },
    })
  }

  function startMarquee(e: React.PointerEvent) {
    e.currentTarget.setPointerCapture(e.pointerId)
    const origin = toWorld(e.clientX, e.clientY)
    /* ⇧-marquee adds to what is already selected */
    const keep = e.shiftKey ? useStore.getState().selectedIds : []
    const unlockSelection = lockTextSelection()
    let moved = false

    function onMove(ev: PointerEvent) {
      const cur = toWorld(ev.clientX, ev.clientY)
      const zoom = useCamera.getState().viewport.zoom
      if (Math.abs(cur.x - origin.x) * zoom + Math.abs(cur.y - origin.y) * zoom > 3) moved = true
      if (!moved) return
      const rect = {
        x: Math.min(origin.x, cur.x),
        y: Math.min(origin.y, cur.y),
        width: Math.abs(cur.x - origin.x),
        height: Math.abs(cur.y - origin.y),
      }
      setMarquee(rect)
      const frames = currentPageCanvas()?.frames ?? []
      /* a hidden frame is not on the stage to be lassoed, and a locked one is
         not the marquee's to take */
      const hits = frames
        .filter(
          (f) =>
            !f.hidden &&
            !f.locked &&
            f.x < rect.x + rect.width &&
            f.x + f.width > rect.x &&
            f.y < rect.y + rect.height &&
            f.y + f.height > rect.y,
        )
        .map((f) => f.id)
      useStore.getState().selectMany([...keep, ...hits.filter((id) => !keep.includes(id))])
    }
    watch(e.pointerId, {
      move: onMove,
      cleanup() {
        setMarquee(null)
        unlockSelection()
      },
      release() {
        /* a plain click on empty canvas clears the selection */
        if (!moved && !e.shiftKey) select(null)
      },
    })
  }

  return { panning: pans > 0, marquee, composeAt, dismissCompose, onPointerDown, toWorld }
}
