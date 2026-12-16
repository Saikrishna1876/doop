import { useEffect } from 'react'
import { setFramesHeld } from '../lib/frameBridge'
import { useStore } from '../lib/store'
import { useCamera } from '../lib/camera'

/*
 * While the canvas zooms, the frames hold their animations still (the frame runtime's hold.ts) and go on from where
 * they stopped once the zoom has rested.
 *
 * A frame whose animations run draws itself again on every zoom step, at the canvas's pixel density. On Kevin's
 * canvas zoomed to fit, ten landing pages with endless animations made a zoom run at 18 fps, the camera still
 * moving half a second after the last input; held, 36 fps and still at once.
 *
 * Only the zoom holds: a pan or a drag gained little or nothing when measured, and panning is how people look
 * around a canvas. Prototype mode holds nothing, its designs are being played.
 */

/** how long after the last zoom step the frames go on: past the settle (Stage), whose relayout draws every frame
 *  again at the new zoom */
const RESUME_MS = 500

export function useHoldAnimationsWhileZooming(): void {
  useEffect(() => {
    let resume = 0
    const release = () => {
      window.clearTimeout(resume)
      setFramesHeld(false)
    }
    const unsubscribe = useStore.subscribe((s, prev) => {
      if (s.prototypeMode && !prev.prototypeMode) release()
    })
    const unsubscribeCamera = useCamera.subscribe((s, prev) => {
      if (useStore.getState().prototypeMode || s.viewport.zoom === prev.viewport.zoom) return
      setFramesHeld(true)
      window.clearTimeout(resume)
      resume = window.setTimeout(release, RESUME_MS)
    })
    return () => {
      unsubscribe()
      unsubscribeCamera()
      release()
    }
  }, [])
}
