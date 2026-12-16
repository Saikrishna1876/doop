import { useEffect, useRef, useState } from 'react'
import { canFullScreen, fullScreenActive, setFullScreen, useFullScreen, watchFullScreen } from '@/lib/fullScreen'

/**
 * The prototype player's full screen (src/lib/fullScreen.ts). Full screen that
 * came on while the player was up, from its button, its key or the system
 * (the macOS menu), is the player's: Esc leaves it before anything else,
 * and closing the player leaves it too. A window that was full screen before
 * the player opened stays so: the player covers it, and Esc goes on to the
 * player's own steps.
 */
export function usePlayerFullScreen() {
  const on = useFullScreen((s) => s.on)
  const [available] = useState(canFullScreen)
  const owned = useRef(false)

  useEffect(() => {
    let live = true
    let stop: (() => void) | undefined
    /* subscribed after the first read, so a window found full screen is not
       taken for one that came on here */
    watchFullScreen()
      .then(() => {
        if (!live) return
        stop = useFullScreen.subscribe((s, prev) => {
          if (s.on !== prev.on) owned.current = s.on
        })
      })
      .catch(console.error)
    return () => {
      live = false
      stop?.()
      if (owned.current && fullScreenActive()) setFullScreen(false).catch(console.error)
      owned.current = false
    }
  }, [])

  function toggle() {
    const next = !fullScreenActive()
    if (next) owned.current = true
    setFullScreen(next).catch(console.error)
  }

  /** Esc: leave the player's full screen; false when there is none to leave. */
  function leave(): boolean {
    if (!owned.current || !fullScreenActive()) return false
    setFullScreen(false).catch(console.error)
    return true
  }

  return { on, available, toggle, leave }
}
