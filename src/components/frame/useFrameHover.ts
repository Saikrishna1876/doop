import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { Frame } from '../../../shared/types'
import { askFrameWindow } from '../../lib/frameBridge'
import { useStore } from '../../lib/store'
import { designPoint } from './coordinates'
import { locate, pickedHere, type HoverHit } from './frameProbe'

interface HoverOptions {
  frame: Frame
  iframeRef: React.RefObject<HTMLIFrameElement | null>
  runtimeReady: boolean
  runtimeDocument: { html: string; request: number } | null
  html: string
  text: boolean
  blocked: boolean
}

export function useFrameHover({ frame, iframeRef, runtimeReady, runtimeDocument, html, text, blocked }: HoverOptions) {
  /* the design point the latest hover probe was asked at, and the one its
     answer (the `hover` drawn) is for: probes are throttled with no trailing
     one, so the drawn hover can be for a spot the pointer has left */
  const hoverAsked = useRef<{ x: number; y: number } | null>(null)
  const hoverAnswered = useRef<{ x: number; y: number } | null>(null)
  /* ---- hover inspection (paper.design-style element outlines) ---- */
  const [hover, setHover] = useState<HoverHit | null>(null)
  const hoverReq = useRef(0)
  const hoverKey = useRef<string | null>(null)

  const hoverLast = useRef(0)
  /* where the pointer last was over this frame, in design px, while it is
     still over it: the document under it can change without it moving */
  const hoverAt = useRef<{ x: number; y: number } | null>(null)
  function sendHover(x: number, y: number, source: 'pointer' | 'camera' | 'refresh') {
    hoverAt.current = { x, y }
    /* pointermove fires every frame — one probe per ~40ms is plenty */
    const now = Date.now()
    if (source === 'pointer') {
      if (now - hoverLast.current < 40) return
      hoverLast.current = now
    }
    const request = ++hoverReq.current
    hoverAsked.current = { x, y }
    const win = iframeRef.current?.contentWindow
    if (!win) return
    void askFrameWindow(win, 'doop:hover', { x, y, text, selected: pickedHere(frame.id) }).then((reply) => {
      /* a newer hover, or a clear, has asked since */
      if (!reply || request !== hoverReq.current) return
      /* A pan can cross many layers. Keep the current one while the pointer
         still hits it, then wait for the camera to settle before picking another. */
      const hit = source === 'camera' && reply.hit?.selector !== hover?.selector ? null : reply.hit
      hoverAnswered.current = hoverAsked.current
      /* only re-render when the outlined element actually changes */
      const key = hit ? JSON.stringify([hit.selector, hit.rect, hit.href, hit.linkRect]) : null
      if (key !== hoverKey.current) {
        hoverKey.current = key
        setHover(hit)
      }
    })
  }

  function clearHover() {
    hoverReq.current += 1 // drop any in-flight result
    hoverKey.current = null
    setHover(null)
  }

  function leaveHover() {
    hoverAt.current = null
    clearHover()
  }

  /* the document changed under a still pointer (⌫ took the hovered layer,
     a save landed): the outline drawn for the old document is stale, so ask
     again at the same point once the runtime shows the new one — the
     element now under the pointer is outlined, or nothing is */
  const refreshHover = useEffectEvent(() => {
    const at = hoverAt.current
    if (!at) return
    /* the old outline's key must match no answer, not even "nothing here",
       so the reply always redraws */
    hoverKey.current = 'stale'
    if (blocked) {
      clearHover()
      return
    }
    sendHover(at.x, at.y, 'refresh')
  })
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- discard the old outline when the iframe acknowledges a new document
    if (runtimeDocument) refreshHover()
  }, [runtimeDocument, text])

  /* a Layers row under the pointer outlines its element here, the same as a
     hover over the frame: ask the runtime where the element is, and draw the
     answer (the `doop:locate` reply below) as the hover outline. A string
     selector keeps the selection identity-stable, so memo holds. */
  const layerHover = useStore((s) => (s.hoveredLayer?.frameId === frame.id ? s.hoveredLayer.selector : null))
  const [seenLayerHover, setSeenLayerHover] = useState(layerHover)
  if (seenLayerHover !== layerHover) {
    setSeenLayerHover(layerHover)
    /* the row was left: its outline goes (the drawn layer outline already
       reset the canvas hover's dedup key, so the next pointer hover draws) */
    if (!layerHover) setHover(null)
  }

  useEffect(() => {
    if (!runtimeReady || !layerHover) return
    let cancelled = false
    locate(iframeRef.current, layerHover, ({ rect, selector }) => {
      /* the pointer may have left the row while the runtime looked: a late
         reply must not paint an outline nobody is hovering */
      const hovered = useStore.getState().hoveredLayer
      if (cancelled || selector !== layerHover || hovered?.frameId !== frame.id || hovered.selector !== layerHover)
        return
      /* the tag of the selector's last step: "section:nth-of-type(2)" → "section" */
      const tag = (selector.split('>').at(-1) ?? '').trim().split(/[:.#[]/)[0] ?? ''
      hoverKey.current = null
      setHover(rect ? { tag, selector, rect } : null)
    })
    return () => {
      cancelled = true
    }
  }, [runtimeReady, runtimeDocument, html, layerHover, frame.id, iframeRef])

  function onCameraMove(at: { x: number; y: number } | null, moving: boolean) {
    if (layerHover) return
    if (!at) return leaveHover()
    if (blocked || !frame.html || !runtimeReady || (moving && !hover)) return
    /* Zooming around the pointer usually leaves its design point unchanged. */
    const last = hoverAsked.current
    if (moving && last && Math.hypot(at.x - last.x, at.y - last.y) < 0.01) return
    sendHover(at.x, at.y, moving ? 'camera' : 'refresh')
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    /* where the pointer is stays current through a drag or a resize
                 too: once the gesture's save lands, the hover is probed again
                 at the pointer's spot, which the gesture has moved */
    const at = designPoint(e, e.currentTarget, frame.rotation)
    hoverAt.current = at

    if (!blocked && frame.html && runtimeReady) sendHover(at.x, at.y, 'pointer')
  }

  function answeredAt(at: { x: number; y: number }) {
    const answered = hoverAnswered.current
    return !!answered && Math.hypot(at.x - answered.x, at.y - answered.y) <= 2
  }
  return { hover, clearHover, leaveHover, onPointerMove, onCameraMove, answeredAt }
}
