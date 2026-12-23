import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { rotateVector } from '../../../shared/frameRotation'
import type { Frame } from '../../../shared/types'
import type { RuntimePortMessage } from '../../frame-runtime/protocol'
import { unpark } from '../../hooks/use-parked-frames'
import { useStore } from '../../lib/store'
import { useCamera } from '../../lib/camera'
import {
  finishFrameSettle,
  onFrameMessage,
  postToFrame,
  registerFrameWindow,
  unregisterFrameWindow,
} from '../../lib/frameBridge'
import { FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY } from '../../lib/layoutZoom'
import { desktopPlatform } from '../../lib/shell'
import { useStore } from '../../lib/store'

interface RuntimeOptions {
  frame: Frame
  layoutZoom: number
  iframeRef: React.RefObject<HTMLIFrameElement | null>
  surfaceRef: React.RefObject<HTMLDivElement | null>
  onEdit: (html: string, discrete: boolean, edit: number | null) => void
  onReady: () => void
}

/** The port belongs to the mounted iframe. Document updates reuse the same connection. */
export function useFrameRuntime({ frame, layoutZoom, iframeRef, surfaceRef, onEdit, onReady }: RuntimeOptions) {
  /* the iframe's place in the frame, which it leaves while parked (useParkedFrames) */
  const homeRef = useRef<HTMLDivElement | null>(null)
  useLayoutEffect(() => {
    const home = homeRef.current
    return () => unpark(home)
  }, [])
  const [runtimeGeneration, setRuntimeGeneration] = useState(0)
  const runtimeReady = runtimeGeneration > 0
  const macDesktop = desktopPlatform() === 'macos'
  const activePreview = useStore((s) => macDesktop && s.selectedIds.length === 1 && s.selectedIds[0] === frame.id)
  // A reloaded iframe needs the current selection even when it hasn't changed.
  useEffect(() => {
    if (macDesktop && runtimeGeneration > 0)
      postToFrame(iframeRef.current?.contentWindow, { type: 'doop:active-preview', on: activePreview })
  }, [macDesktop, runtimeGeneration, activePreview, iframeRef])
  /* the margin the iframe reaches past a standalone shape's box, so a stroke
     spills past it as in Figma (the runtime asks, see `bleed` there) */
  const [bleed, setBleed] = useState(0)
  /* Private to the bootstrap runtime, established before the first design renders. */
  const runtimePort = useRef<MessagePort | null>(null)

  const saveEdit = useEffectEvent(onEdit)
  const resetDocument = useEffectEvent(onReady)
  const sentCursor = useRef<string | null>(null)
  const syncCursor = useCallback(() => {
    const surface = surfaceRef.current
    const win = iframeRef.current?.contentWindow
    if (!surface || !win) return
    const cursor = getComputedStyle(surface).cursor || 'default'
    if (cursor === sentCursor.current) return
    sentCursor.current = cursor
    postToFrame(win, { type: 'doop:cursor', cursor })
  }, [iframeRef, surfaceRef])

  /* the frame's box, which a relayed wheel's point is mapped through */
  const wheelFrame = {
    width: frame.width,
    height: frame.height,
    rotation: frame.rotation ?? 0,
    layoutZoom,
  }
  const wheelFrameRef = useRef(wheelFrame)
  // oxlint-disable-next-line react/refs -- the latest box, for the wheel listener attached once
  wheelFrameRef.current = wheelFrame
  useEffect(() => {
    /* a key pressed while the focus sits in this frame's document: replay
       it on the iframe, where it bubbles to the canvas shortcuts as if the
       page had the focus. Keys arrive over a private port handed to the
       runtime before any design script runs, so a script in the frame
       cannot forge one; a frame without the focus is not heard anyway, and
       the keys that remove things (⌫, Delete) never travel */
    function onRuntimeMessage(ev: MessageEvent) {
      const iframe = iframeRef.current
      if (!iframe?.contentWindow) return
      /* only the runtime holds the other end of the port */
      const relay = ev.data as RuntimePortMessage | undefined
      /* Inspector edits arrive while the panel holds focus. Only keys need
         the iframe to be focused. */
      if (relay?.event === 'edited') {
        if (typeof relay.html === 'string')
          saveEdit(relay.html, relay.discrete === true, typeof relay.edit === 'number' ? relay.edit : null)
        return
      }
      if (relay?.event === 'settled') {
        if (typeof relay.reqId === 'number') finishFrameSettle(iframe.contentWindow, relay.reqId)
        return
      }
      if (relay?.event === 'edit-click') {
        useStore.getState().setOpenCommentThread(null)
        return
      }
      /* replayed on the iframe, the wheel bubbles to the stage, which zooms or pans
         as it does over the shield */
      if (relay?.event === 'wheel') {
        const { x, y, deltaY } = relay
        if (typeof x !== 'number' || typeof y !== 'number' || typeof deltaY !== 'number') return
        /* the iframe's box shares the frame's centre whatever its bleed or
           turn: the point is taken from the centre, turned with the frame */
        const box = iframe.getBoundingClientRect()
        const { width, height, rotation, layoutZoom } = wheelFrameRef.current
        // Wheel deltas arrive in the document's pixels, including its own settled zoom.
        const density = FRAME_DOCUMENTS_TAKE_ZOOM_AS_DENSITY ? layoutZoom * Number(iframe.style.zoom || 1) : 1
        const zoom = useCamera.getState().viewport.zoom
        const offset = rotateVector({ x: (x - width / 2) * zoom, y: (y - height / 2) * zoom }, rotation)
        iframe.dispatchEvent(
          new WheelEvent('wheel', {
            deltaX: (typeof relay.deltaX === 'number' ? relay.deltaX : 0) * density,
            deltaY: deltaY * density,
            ctrlKey: relay.ctrlKey === true,
            metaKey: relay.metaKey === true,
            shiftKey: relay.shiftKey === true,
            clientX: box.left + box.width / 2 + offset.x,
            clientY: box.top + box.height / 2 + offset.y,
            bubbles: true,
            cancelable: true,
          }),
        )
        return
      }
      if (document.activeElement !== iframe || !document.hasFocus()) return
      if (!relay || (relay.event !== 'keydown' && relay.event !== 'keyup')) return
      if (typeof relay.key !== 'string' || typeof relay.code !== 'string') return
      const { event, key, code } = relay
      if (key === 'Backspace' || key === 'Delete') return
      iframe.dispatchEvent(
        new KeyboardEvent(event, {
          key,
          code,
          ctrlKey: relay.ctrlKey === true,
          metaKey: relay.metaKey === true,
          shiftKey: relay.shiftKey === true,
          altKey: relay.altKey === true,
          repeat: relay.repeat === true,
          bubbles: true,
          cancelable: true,
        }),
      )
    }
    const frameWindow = () => iframeRef.current?.contentWindow
    const unsubscribe = onFrameMessage(frameWindow, (message) => {
      const win = frameWindow()
      if (message.type === 'doop:frame-ready' && win) {
        /* a fresh document wears no canvas cursor yet: forget what the last
           one was sent, and send it once the first render has settled (the
           effect below sends it too on the first boot; the second is a no-op) */
        sentCursor.current = null
        resetDocument()
        window.requestAnimationFrame(syncCursor)
        /* once per document: the ready signal arrives before the design's
           HTML, so only the runtime can be listening for the port */
        if (!runtimePort.current) {
          const channel = new MessageChannel()
          channel.port1.onmessage = onRuntimeMessage
          runtimePort.current = channel.port1
          postToFrame(win, { type: 'doop:runtime-port' }, [channel.port2])
        }
        setRuntimeGeneration((generation) => generation + 1)
      }
      if (message.type === 'doop:bleed-want') {
        /* the document's own number, kept to what an iframe can grow by */
        const px = Number(message.px)
        setBleed(Number.isFinite(px) ? Math.min(1024, Math.max(0, px)) : 0)
      }
    })
    return () => {
      unsubscribe()
      runtimePort.current?.close()
      runtimePort.current = null
    }
  }, [iframeRef, syncCursor])
  /* the runtime insets its body by the margin once the iframe has grown by it */
  useLayoutEffect(() => {
    if (runtimeReady) postToFrame(iframeRef.current?.contentWindow, { type: 'doop:bleed', px: bleed })
  }, [runtimeReady, bleed, iframeRef])
  /* once the runtime answers, the element panel may talk to this document */
  useEffect(() => {
    const win = iframeRef.current?.contentWindow
    if (!runtimeReady || !win) return
    registerFrameWindow(frame.id, win)
    return () => unregisterFrameWindow(frame.id, win)
  }, [runtimeReady, frame.id, iframeRef])

  return { homeRef, runtimeReady, bleed, syncCursor }
}
