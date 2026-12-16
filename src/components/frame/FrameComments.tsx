import { type ReactNode, useContext, useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ElementComment, Frame } from '../../../shared/types'
import {
  FRAME_COMMENT_SELECTOR,
  isElementComment,
  isFrameComment,
  elementCommentPosition,
} from '../../../shared/comments'
import { elementIdSelector } from '../../../shared/elementId'
import { api, errorMessage, noticeFailure } from '../../lib/api'
import { postToFrame } from '../../lib/frameBridge'
import { useT } from '../../lib/i18n'
import { posthog } from '../../lib/posthog'
import type { TextFormatState } from '../../lib/richText'
import { useStore } from '../../lib/store'
import { cn } from '../../lib/utils'
import { CommentComposer, CommentPin, CommentThread } from '../CommentPopovers'
import { FramePopoverLayer } from '../FrameLabelLayer'
import { isResidentLimit } from '../TeamAllowance'
import { TextFormatToolbar } from '../TextFormatToolbar'
import { locate, type ProbeHit } from './frameProbe'
import type { useFrameComments } from './useFrameComments'
import type { useFrameDocument } from './useFrameDocument'

/* The text formatting bar and the composer are not capped, like the rest of the
   comment UI (CommentPopovers): screen UI the user reads and types in keeps
   its size at every zoom, the way Figma's comment pins do. */
const POPOVER_SCALE = '[transform:scale(calc(1/var(--zoom,1)))_translateY(calc(-100%_-_8px))]'

interface FrameCommentsProps {
  frame: Frame
  iframeRef: React.RefObject<HTMLIFrameElement | null>
  frameDocument: Pick<ReturnType<typeof useFrameDocument>, 'html' | 'runtimeReady' | 'runtimeDocument'>
  threads: ReturnType<typeof useFrameComments>
  anchor: ProbeHit | null
  editing: boolean
  textFormat: TextFormatState
  setProbe: (hit: ProbeHit | null) => void
  closePopovers: () => void
}

/** Pins live in frame coordinates. The composer and formatting bar share the Stage's popover layer. */
export function FrameComments({
  frame,
  iframeRef,
  frameDocument,
  threads,
  anchor,
  editing,
  textFormat,
  setProbe,
  closePopovers,
}: FrameCommentsProps) {
  const t = useT()
  const { html, runtimeReady, runtimeDocument } = frameDocument
  const { frameComments, comments, openThread, setOpenThread, composing, setComposing } = threads
  const popoverLayer = useContext(FramePopoverLayer)
  /* the composer and the text formatting bar are drawn in the Stage's layer
     above its overlays, inside a copy of this frame's box (and turn), so their
     frame coords place them as they would in the frame itself */
  const overFrame = (popover: ReactNode) =>
    popoverLayer
      ? createPortal(
          <div
            className="pointer-events-none absolute"
            style={{
              left: frame.x,
              top: frame.y,
              width: frame.width,
              height: frame.height,
              transform: frame.rotation ? `rotate(${frame.rotation}deg)` : undefined,
            }}
          >
            {popover}
          </div>,
          popoverLayer,
        )
      : popover
  /* ⇧C hides the pins (an open thread stays); the Comment tool shows them */
  const pinsShown = useStore((s) => s.viewOptions.comments || s.tool === 'comment')
  /* a pin being dragged stays mounted: its release listeners live on it */
  const draggedPin = useStore((s) => s.commentDrag?.id)
  const [pinPos, setPinPos] = useState<Record<string, { x: number; y: number } | null>>({})
  /* keep comment pins glued to their elements: re-locate whenever the frame's
     html or the comment set changes, or a pin is moved onto another element */
  const commentKey = JSON.stringify(comments.map((c) => [c.id, c.elementId, c.x, c.y, c.elementOrigin]))
  useEffect(() => {
    if (!runtimeReady) return
    for (const c of comments) {
      if (!isElementComment(c)) continue
      locate(iframeRef.current, elementIdSelector(c.elementId), ({ rect }) =>
        setPinPos((m) => ({ ...m, [c.id]: rect ? { x: rect.x, y: rect.y } : null })),
      )
    }
  }, [runtimeReady, runtimeDocument, html, frame.width, frame.height, commentKey]) // oxlint-disable-line react-hooks/exhaustive-deps

  return (
    <div data-comment-ui className="pointer-events-none absolute inset-0">
      {comments.map((c) => {
        const pos = isFrameComment(c) ? { x: c.x, y: c.y } : elementCommentPosition(c, pinPos[c.id])
        const open = openThread === c.id
        if (!pos || (!pinsShown && !open && draggedPin !== c.id)) return null
        const replies = frameComments.filter((r) => r.parentId === c.id).reverse() // store is newest-first
        const thread: [ElementComment, ...ElementComment[]] = [c, ...replies.sort((a, b) => a.at - b.at)]
        return (
          <CommentPin
            key={c.id}
            thread={thread}
            open={open}
            left={pos.x}
            top={pos.y}
            onToggle={() => {
              setProbe(null)
              setComposing(false)
              setOpenThread(open ? null : c.id)
            }}
          >
            <CommentThread
              thread={thread}
              onReply={(text, mentions) =>
                api
                  .replyComment(c.id, text, mentions)
                  .then(() => posthog.capture('element_comment_replied'))
                  .catch((err) => {
                    /* the wall explains a hit limit; anything else
                                 surfaces in the thread so the draft survives */
                    if (isResidentLimit(err)) useStore.getState().setLimitWall(true)
                    throw err
                  })
              }
              onResolve={() => {
                api
                  .resolveComment(c.id)
                  .then(() => posthog.capture('element_comment_resolved'))
                  .catch(noticeFailure(t('stage.resolveFailed')))
                setOpenThread(null)
              }}
              onRetry={(id) =>
                api.retryComment(id).catch((err) => {
                  if (isResidentLimit(err)) useStore.getState().setLimitWall(true)
                  else console.error(err)
                })
              }
            />
          </CommentPin>
        )
      })}

      {anchor &&
        overFrame(
          <div
            className={cn('pointer-events-auto absolute z-[7] origin-top-left', POPOVER_SCALE)}
            style={{
              left: Math.min(
                Math.max(composing ? (anchor.point?.x ?? anchor.rect.x) : anchor.rect.x, 4),
                Math.max(4, frame.width - 60),
              ),
              top: Math.max(composing ? (anchor.point?.y ?? anchor.rect.y) : anchor.rect.y, 2),
            }}
            onPointerDown={(e) => e.stopPropagation()}
          >
            {!composing ? (
              <div className="flex w-fit rounded-control bg-ink p-1 shadow-pop">
                <TextFormatToolbar
                  state={textFormat}
                  onFormat={(command) => {
                    posthog.capture('text_formatted', { command })
                    postToFrame(iframeRef.current?.contentWindow, { type: 'doop:text-format', command })
                  }}
                />
              </div>
            ) : (
              <CommentComposer
                placeholder={anchor.selector === FRAME_COMMENT_SELECTOR ? t('stage.commentOnFrame') : undefined}
                onSubmit={(text, mentions) => {
                  /* Keep the clicked point until the element moves. If the
                             element cannot be found in saved HTML, use a frame pin. */
                  api
                    .addComment(frame.id, {
                      selector: anchor.selector,
                      ...(anchor.elementId ? { elementId: anchor.elementId } : {}),
                      snippet: anchor.snippet,
                      text,
                      mentions,
                      x: anchor.point?.x ?? anchor.rect.x,
                      y: anchor.point?.y ?? anchor.rect.y,
                      elementOrigin: { x: anchor.rect.x, y: anchor.rect.y },
                    })
                    .then(() => posthog.capture('element_comment_created'))
                    .catch((err) => {
                      /* an @mention past the free tier raises the wall */
                      if (isResidentLimit(err)) useStore.getState().setLimitWall(true)
                      else useStore.getState().pushNotice(errorMessage(err, t('stage.commentFailed')))
                    })
                  if (editing) setComposing(false)
                  else closePopovers()
                }}
                onCancel={() => (editing ? setComposing(false) : closePopovers())}
              />
            )}
          </div>,
        )}
    </div>
  )
}
