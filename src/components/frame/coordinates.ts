import { unrotatePoint } from '../../../shared/frameRotation'
import { useCamera } from '../../lib/camera'

/** Where a pointer event landed relative to an element, in design px (screen
 *  px over the camera zoom: the frame lives inside the zoomed stage). */
export function designPoint(
  e: Pick<MouseEvent, 'clientX' | 'clientY'>,
  el: Element,
  rotation = 0,
): { x: number; y: number } {
  const box = el.getBoundingClientRect()
  const zoom = useCamera.getState().viewport.zoom
  if (!rotation) return { x: (e.clientX - box.left) / zoom, y: (e.clientY - box.top) / zoom }
  /* a turned frame's box is the axis-aligned bounds of the turned element:
     the press is turned back about its centre to land in the design */
  const size =
    el instanceof HTMLElement
      ? { width: el.offsetWidth * zoom, height: el.offsetHeight * zoom }
      : { width: box.width, height: box.height }
  const at = unrotatePoint({ x: e.clientX, y: e.clientY }, box, size, rotation)
  return { x: at.x / zoom, y: at.y / zoom }
}

/** Where a press landed on its target, as `offsetX` measured it; `offsetX`
 *  itself counts zoomed px in Chromium under the world's CSS zoom. */
export function designOffset(e: React.PointerEvent<HTMLElement>, rotation = 0): { x: number; y: number } {
  return designPoint(e, e.target instanceof HTMLElement ? e.target : e.currentTarget, rotation)
}
