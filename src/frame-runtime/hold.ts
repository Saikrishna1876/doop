/* The design's animations held still while the canvas zooms (doop:hold). A
   frame whose animations run draws itself again on every step of a zoom, at
   the canvas's pixel density; held, it is drawn once per step like a still
   page, and it goes on from where it stopped once the zoom rests.

   Held: every animation the browser runs for the document (CSS animations
   and transitions, and the design's own Web Animations) at speed 0, and the
   clock of every SVG's own animations (<animate>) paused. Speed rather than
   pause(): once a script pauses or plays a CSS animation, the browser stops
   following the design's animation-play-state for it, so a ticker that
   pauses on hover would stop pausing. The design's scripts run on: a loop
   held back would jump ahead by the time it missed, as most draw from the
   clock. An animation that starts while held runs.

   Only a frame that animates is told to hold: a message wakes a frame, and
   on a canvas of hundreds the messages alone made a zoom lag. So the runtime
   says once that its document animates (doop:animates), on the browser's own
   event when a CSS animation or an SVG <animate> starts. A frame whose only
   animations are a script's Web Animations goes unheld. */

import { postToEditor } from './channel'

interface Held {
  animations: { animation: Animation; rate: number }[]
  svgs: SVGSVGElement[]
}

let held: Held | null = null
let told = false

function tellAnimates(): void {
  if (told) return
  told = true
  postToEditor({ type: 'doop:animates' })
}

export function installHold(): void {
  window.addEventListener('animationstart', tellAnimates, true)
  /* an SVG <animate>'s start, which does not bubble */
  window.addEventListener('beginEvent', tellAnimates, true)
}

export function setHeld(on: boolean): void {
  if (on === (held !== null)) return
  if (on) {
    const animations = document
      .getAnimations()
      .filter((animation) => animation.playState === 'running' && animation.playbackRate !== 0)
      .map((animation) => ({ animation, rate: animation.playbackRate }))
    for (const { animation } of animations) animation.playbackRate = 0
    /* an SVG's animations run on its outermost <svg>'s clock */
    const svgs = [...document.querySelectorAll('svg')].filter(
      (svg) => !svg.parentElement?.closest('svg') && !svg.animationsPaused(),
    )
    for (const svg of svgs) svg.pauseAnimations()
    held = { animations, svgs }
    return
  }
  const { animations, svgs } = held!
  held = null
  /* a speed the design set meanwhile is its own */
  for (const { animation, rate } of animations) if (animation.playbackRate === 0) animation.playbackRate = rate
  for (const svg of svgs) svg.unpauseAnimations()
}
