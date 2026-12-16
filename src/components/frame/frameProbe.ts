import { FRAME_COMMENT_SELECTOR } from '../../../shared/comments'
import type { FrameRequests } from '../../frame-runtime/protocol'
import { askFrameWindow } from '../../lib/frameBridge'
import { pickedSelectors, useStore } from '../../lib/store'

export interface ProbeHit {
  selector: string
  /** the `data-doop-id` the element already wears, if something stamped one */
  elementId?: string
  /** where the click landed, in design px, when the hit came from one */
  point?: { x: number; y: number }
  tag: string
  text: string
  snippet: string
  rect: { x: number; y: number; width: number; height: number }
  /** whether a width/height applies to the box (not an inline text run) */
  sizable?: boolean
  /** the element's own turn, degrees clockwise, and its box before it:
   *  the selection furniture is drawn on the box and turned with it */
  rotation?: number
  box?: { width: number; height: number }
  /** inside a locked layer: selectable, but it takes no edits */
  locked?: boolean
}

/** Ask the frame's runtime where the element behind `selector` is now:
 *  comment pins, outlines of a pick. `then` hears only an answer. */
export function locate(
  iframe: HTMLIFrameElement | null,
  selector: string,
  then: (found: FrameRequests['doop:locate']['reply']) => void,
) {
  const win = iframe?.contentWindow
  if (!win) return
  void askFrameWindow(win, 'doop:locate', { selector }).then((reply) => {
    if (reply) then(reply)
  })
}

/* a comment on the frame as a whole, anchored at the point clicked */
export function frameCommentHit(x: number, y: number): ProbeHit {
  return { selector: FRAME_COMMENT_SELECTOR, tag: 'frame', text: '', snippet: '', rect: { x, y, width: 0, height: 0 } }
}

export interface HoverHit {
  tag: string
  /** the runtime's positional path to the element, the same language the picked element's `probe` speaks */
  selector: string
  rect: { x: number; y: number; width: number; height: number }
  href?: string | null
  /** the box of the link around the pointer, in design px */
  linkRect?: { x: number; y: number; width: number; height: number } | null
}

/* the layers picked in this frame, which tell the runtime how deep in its
     groups a click lands */
export function pickedHere(frameId: string): string[] {
  const s = useStore.getState()
  return s.selectedElement?.frameId === frameId ? pickedSelectors(s) : []
}
