import { useEffect, useState } from 'react'
import type { Frame } from '../../../shared/types'
import { useStore } from '../../lib/store'
import { frameCommentHit } from './frameProbe'
import type { useFrameSelection } from './useFrameSelection'

/** ?comment=<rootId> — the link in a comment email. The thread opens once
 *  Stage has selected the linked frame (deselection closes popovers, and on
 *  first paint no frame is selected yet). Frames that do not hold the
 *  comment ignore it: only a root with that id ever renders an open popover. */
function deepLinkedThread(): string | null {
  return new URLSearchParams(location.search).get('comment')
}

/* where a comment made from the frame's name is pinned: just inside its
   top-left corner, under the name it was made from */
const FRAME_NAME_COMMENT_AT = 12

export function useFrameCommentState() {
  const [composing, setComposing] = useState(false)
  const [openThread, setOpenThread] = useState<string | null>(null)

  return { composing, setComposing, openThread, setOpenThread }
}

interface CommentOptions {
  frame: Frame
  selected: boolean
  state: ReturnType<typeof useFrameCommentState>
  selection: ReturnType<typeof useFrameSelection>
}

export function useFrameComments({ frame, selected, state, selection }: CommentOptions) {
  const { setComposing, setOpenThread } = state
  const { setProbe, setProbeState, closeElementPopovers } = selection
  const frameComments = useStore((s) => s.comments).filter((c) => c.frameId === frame.id)
  /* only thread roots get a pin; replies live inside the root's popover */
  const comments = frameComments.filter((c) => !c.parentId && !c.resolvedAt)
  const [linkedThread, setLinkedThread] = useState<string | null>(deepLinkedThread)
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

  const [wasSelected, setWasSelected] = useState(selected)
  if (wasSelected !== selected) {
    setWasSelected(selected)
    if (selected && linkedThread) {
      /* the emailed thread, now that selection will not close it again */
      setOpenThread(linkedThread)
      setLinkedThread(null)
    }
  }

  /* the Comments panel asked for one of this frame's pins to open: the
     request is consumed once the thread is up, so a remount (a page switch
     back) never reopens it */
  const threadRequest = useStore((s) => s.threadRequest)
  const requestedThread = threadRequest && comments.some((c) => c.id === threadRequest.id) ? threadRequest : null
  const [seenThreadRequest, setSeenThreadRequest] = useState<typeof requestedThread>(null)
  if (requestedThread !== seenThreadRequest) {
    setSeenThreadRequest(requestedThread)
    if (requestedThread) {
      setProbeState(null)
      setComposing(false)
      setOpenThread(requestedThread.id)
    }
  }
  useEffect(() => {
    if (requestedThread) useStore.getState().clearThreadRequest()
  }, [requestedThread])

  return { ...state, frameComments, comments, commentOnFrame }
}
