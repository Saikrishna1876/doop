import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react'
import type { Frame } from '../../shared/types'
import { iframeBleed } from '../lib/frameBleed'
import { useCamera } from '../lib/camera'

/*
 * Frames far off screen are parked: their iframe moves out of the world, which the camera moves, into a holder of
 * its own in the park, which stays still, and moves back when the view comes near.
 *
 * Every frame is an iframe run outside the editor's process. Each camera step moves every iframe in the world, and
 * the browser tells each one where it now sits, through its own main thread, which also carries the input: on a
 * canvas of hundreds of frames those messages are what makes a pan or a zoom lag. A parked iframe does not move, so
 * it is told nothing. It keeps its document, size and layout (`moveBefore` moves it without reloading it): its
 * scripts run, what the editor measures in it answers as before, and it shows again as it was.
 *
 * The frame's box, which stays in the world (its name, ring, pins and grips), is switched off meanwhile
 * (`display: none`): left on, every zoom step restyles it and every wheel event hit-tests it, hundreds of boxes
 * nobody sees. Nothing the editor measures is in it: pins and picks are measured in the document, which is laid
 * out in the park.
 *
 * Where `moveBefore` is missing, nothing is parked.
 *
 * "Far" is more than one stage away from the stage on any side, so a frame is back well before a pan reaches it.
 */

type Camera = { x: number; y: number; zoom: number }
type Size = { width: number; height: number }

const CAN_PARK = typeof Element !== 'undefined' && 'moveBefore' in Element.prototype
/* the most frames off screen brought back in one animation frame: a crowd at once (a fast pan that turns back) is
   one long frame, and such a frame is due back a stage before the screen reaches it */
const BACK_PER_FRAME = 6

/* a parked frame's iframe, by its home (FrameView's `data-frame-home`) */
const parked = new WeakMap<HTMLElement, HTMLIFrameElement>()

/** The frame's box in the world, which is switched off while its iframe is parked. */
const boxOf = (home: HTMLElement) => home.closest<HTMLElement>('[data-frame-box]')

function parkFrame(home: HTMLElement, iframe: HTMLIFrameElement, into: HTMLElement): void {
  const holder = document.createElement('div')
  holder.className = 'absolute left-0 top-0'
  into.append(holder)
  holder.moveBefore(iframe, null)
  parked.set(home, iframe)
  boxOf(home)?.style.setProperty('display', 'none')
}

/**
 * Put a parked frame's iframe back in its home, and drop its holder. FrameView calls it when it unmounts, before React
 * removes the frame's box: the iframe then goes with the box. A remount that follows at once (React's StrictMode
 * replays every effect in development) finds it at home, alive, and the next pass parks it again.
 */
export function unpark(home: HTMLElement | null): void {
  const iframe = home && parked.get(home)
  if (!home || !iframe) return
  parked.delete(home)
  const holder = iframe.parentElement
  boxOf(home)?.style.removeProperty('display')
  if (home.isConnected) home.moveBefore(iframe, null)
  holder?.remove()
}

/**
 * Whether `frame` lies more than `reach` stages away from the stage (0: off it), at camera `vp` on a stage of
 * `stage` px. `bleed`: how far past its box the frame paints, in design px (a standalone shape's strokes).
 */
export function farOffscreen(
  frame: Pick<Frame, 'x' | 'y' | 'width' | 'height' | 'rotation'>,
  vp: Camera,
  stage: Size,
  bleed = 0,
  reach = 1,
): boolean {
  /* a turned frame covers its turned box's bounds, about the same centre */
  const turn = ((frame.rotation ?? 0) * Math.PI) / 180
  const cos = Math.abs(Math.cos(turn))
  const sin = Math.abs(Math.sin(turn))
  const width = frame.width + 2 * bleed
  const height = frame.height + 2 * bleed
  const halfW = ((width * cos + height * sin) / 2) * vp.zoom
  const halfH = ((width * sin + height * cos) / 2) * vp.zoom
  const cx = vp.x + (frame.x + frame.width / 2) * vp.zoom
  const cy = vp.y + (frame.y + frame.height / 2) * vp.zoom
  return (
    cx + halfW < -reach * stage.width ||
    cx - halfW > (1 + reach) * stage.width ||
    cy + halfH < -reach * stage.height ||
    cy - halfH > (1 + reach) * stage.height
  )
}

/**
 * Park the iframes of frames far off the stage `stageRef` in `parkRef`, and bring them back to their home
 * (FrameView's `data-frame-home`, in the world `worldRef`) when they come near. Runs on every camera step, outside
 * React. Returns what the world's frame list calls with the page's frames whenever it drew them: after React put a
 * new frame's box in, before the browser lays it out, so a far frame is parked before it is ever placed.
 */
export function useParkedFrames(
  stageRef: RefObject<HTMLElement | null>,
  worldRef: RefObject<HTMLElement | null>,
  parkRef: RefObject<HTMLElement | null>,
  onVisibilityChange: () => void,
): (frames: readonly Frame[]) => void {
  const update = useRef(() => {})
  const drawn = useRef<readonly Frame[]>([])
  useLayoutEffect(() => {
    const stage = stageRef.current
    const world = worldRef.current
    const park = parkRef.current
    if (!CAN_PARK || !stage || !world || !park) return
    /* out of reach of Tab and of screen readers: a parked frame is nowhere to be seen (React 18 does not know the
       attribute) */
    park.inert = true
    let size: Size = { width: stage.clientWidth, height: stage.clientHeight }
    let byId = new Map<string, Frame>()
    let indexed: readonly Frame[] | undefined
    /* frames due back, waiting for the next animation frame (see BACK_PER_FRAME) */
    let pending = 0
    update.current = () => {
      if (drawn.current !== indexed) {
        indexed = drawn.current
        byId = new Map(indexed.map((f) => [f.id, f]))
      }
      const vp = useCamera.getState().viewport
      /* frames due back that are still off screen, which can wait their turn */
      const back: { home: HTMLElement; distance: number }[] = []
      for (const home of world.querySelectorAll<HTMLElement>('[data-frame-home]')) {
        const frame = byId.get(home.dataset.frameHome ?? '')
        const away = parked.get(home)
        const iframe = away ?? home.querySelector('iframe')
        if (!frame || !iframe) continue
        const bleed = iframeBleed(iframe)
        const far = farOffscreen(frame, vp, size, bleed)
        if (far && !away) {
          parkFrame(home, iframe, park)
        } else if (!far && away && !farOffscreen(frame, vp, size, bleed, 0)) {
          unpark(home)
        } else if (!far && away) {
          const cx = vp.x + (frame.x + frame.width / 2) * vp.zoom - size.width / 2
          const cy = vp.y + (frame.y + frame.height / 2) * vp.zoom - size.height / 2
          back.push({ home, distance: Math.hypot(cx, cy) })
        }
      }
      /* the nearest first */
      back.sort((a, b) => a.distance - b.distance)
      for (const { home } of back.slice(0, BACK_PER_FRAME)) unpark(home)
      if (back.length > BACK_PER_FRAME && !pending)
        pending = requestAnimationFrame(() => {
          pending = 0
          update.current()
        })
    }
    update.current()
    const unsub = useCamera.subscribe(() => update.current())
    const resize = new ResizeObserver(() => {
      size = { width: stage.clientWidth, height: stage.clientHeight }
      update.current()
    })
    resize.observe(stage)
    return () => {
      unsub()
      resize.disconnect()
      cancelAnimationFrame(pending)
      update.current = () => {}
    }
  }, [stageRef, worldRef, parkRef])
  return useCallback(
    (frames: readonly Frame[]) => {
      drawn.current = frames
      update.current()
      // A frame can enter the viewport without a camera move.
      onVisibilityChange()
    },
    [onVisibilityChange],
  )
}
