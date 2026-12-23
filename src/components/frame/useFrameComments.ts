import { useState } from 'react'
import type { Frame } from '../../../shared/types'
import { useStore } from '../../lib/store'
import { frameCommentHit } from './frameProbe'
import type { useFrameSelection } from './useFrameSelection'

/* where a comment made from the frame's name is pinned: just inside its
   top-left corner, under the name it was made from */
const FRAME_NAME_COMMENT_AT = 12

interface CommentOptions {
  frame: Frame
  composing: boolean
  setComposing: (value: boolean) => void
  selection: ReturnType<typeof useFrameSelection>
}

export function useFrameComments({ frame, composing, setComposing, selection }: CommentOptions) {
  const { setProbe, setProbeState, closeElementPopovers } = selection
  const frameComments = useStore((s) => s.comments).filter((c) => c.frameId === frame.id)
  /* only thread roots get a pin; replies live inside the root's popover */
  const comments = frameComments.filter((c) => !c.parentId && !c.resolvedAt)
  const openThread = useStore((s) =>
    s.openCommentThreadId && comments.some((c) => c.id === s.openCommentThreadId) ? s.openCommentThreadId : null,
  )

  function commentOnFrame() {
    closeElementPopovers()
    /* a frame smaller than the inset keeps the pin on itself, at its middle */
    setProbe(
      frameCommentHit(
        Math.min(FRAME_NAME_COMMENT_AT, frame.width / 2),
        Math.min(FRAME_NAME_COMMENT_AT, frame.height / 2),
      ),
    )
    setComposing(true)
  }

  /* A pin, panel row and email link all open the same thread. */
  const [previous, setPrevious] = useState(openThread)
  if (previous !== openThread) {
    setPrevious(openThread)
    if (openThread) {
      setProbeState(null)
      setComposing(false)
    }
  }

  return { composing, setComposing, openThread, frameComments, comments, commentOnFrame }
}
