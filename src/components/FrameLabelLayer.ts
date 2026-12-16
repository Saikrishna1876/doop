import { createContext } from 'react'

/** The Stage's screen-space layer the selected frame's size badge is portalled
 *  into: outside the zoomed world, so it keeps its size, its gap to the frame
 *  and crisp text at every zoom. Frame names are not here: they sit inside
 *  their frame so they stack with it. Null outside a Stage. */
export const FrameLabelLayer = createContext<HTMLElement | null>(null)

/** The Stage's screen-space layer an open comment thread is portalled into,
 *  above the size badges, so no badge covers it (CommentPin keeps it on its
 *  pin). Null outside a Stage, where the thread hangs off its pin. */
export const CommentThreadLayer = createContext<HTMLElement | null>(null)

/** The Stage's world-space layer a frame's comment composer and text formatting
 *  bar are portalled into: after the overlays drawn over the frames (prototype
 *  connectors, flows, guides), so none of them crosses what is being typed.
 *  Null outside a Stage, where they stay in their frame. */
export const FramePopoverLayer = createContext<HTMLElement | null>(null)
