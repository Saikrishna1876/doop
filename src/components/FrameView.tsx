import { memo, useEffect, useRef, useState } from 'react'
import type { Frame } from '../../shared/types'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { isCanvasElement } from '../lib/drawing'
import { cn } from '../lib/utils'
import { useElementMove } from './ElementMove'
import { useFrameEditors } from './frame/useFrameEditors'
import { useFrameDocument } from './frame/useFrameDocument'
import { DUP_CURSOR } from './frame/frameDuplicate'
import { useFrameDrag } from './frame/useFrameDrag'
import { framePress } from './frame/framePress'
import { FrameOverlays, SELECTION_CHROME_Z } from './frame/FrameOverlays'
import { FrameSurface } from './frame/FrameSurface'
import { FrameSizeBadge, FrameTitle } from './frame/FrameTitle'
import { FrameComments } from './frame/FrameComments'
import { useFrameComments, useFrameCommentState } from './frame/useFrameComments'
import { useFrameHover } from './frame/useFrameHover'
import { useFrameSelection } from './frame/useFrameSelection'
import { useFrameEditing, useFrameEditSession } from './frame/useFrameEditing'
import { useFrameMenu } from './frame/useFrameMenu'
import { useFrameLinks } from './frame/useFrameLinks'

export { FrameFailed, HiddenFrameView } from './frame/FrameFallbacks'

/* Counter-scaled overlays (labels, pins, popovers) get their scale from the
   `--zoom` CSS variable the Stage sets, so a viewport change never re-renders
   this component — memo holds as long as the frame and layout zoom are unchanged. */
export const FrameView = memo(function FrameView({
  frame,
  stack,
  layoutZoom,
  onFollowLink,
}: {
  frame: Frame
  /** its place in the page's paint order (the Stage's z-index), front highest */
  stack?: number
  layoutZoom: number
  onFollowLink?: (source: Frame, href: string) => void
}) {
  const surfaceRef = useRef<HTMLDivElement>(null)
  const elementMove = useElementMove(frame, layoutZoom)
  const selected = useStore((s) => s.selectedIds.includes(frame.id))
  const contextMenuOpen = useStore((s) => s.ctxMenu?.frameId === frame.id)
  /* space held: the shield stays up even in edit mode, so the press reaches
     the Stage and pans instead of vanishing into the editable iframe */
  const panMode = useStore((s) => s.panMode)
  const fileDragging = useStore((s) => s.fileDragging)
  /* the canvas tool: Hand lets presses fall through to the Stage, Comment
     turns a click on the surface into a comment on the element under it */
  const tool = useStore((s) => s.tool)
  /* a view or comment link: the frame can be selected and looked at, never
     moved, resized or edited — the server refuses those writes anyway */
  const readOnly = useStore((s) => !canEditOpenCanvas(s))
  const flash = useStore((s) => s.flashes[frame.id])
  const stream = useStore((s) => s.streams[frame.id])
  const editors = useFrameEditors(frame.id)
  /* a grip on the selected element is being dragged: no hover outlines
     meanwhile, and the selection outline follows the element */
  const [resizing, setResizing] = useState(false)
  const session = useFrameEditSession()
  const { editing, suspendPost } = session

  const remoteEditor = editors[0]

  /* The iframe loads a bootstrap once; HTML is posted in and DOM-morphed in
     place, so updates never white-flash the frame with a full reload. */
  const iframeRef = useRef<HTMLIFrameElement | null>(null)
  const frameDocument = useFrameDocument({
    frame,
    layoutZoom,
    iframeRef,
    surfaceRef,
    streaming: !!stream,
    editing,
    suspendPost,
  })
  const { runtimeReady, html, composed, runtimeDocument, isDocumentCurrent } = frameDocument
  const commentState = useFrameCommentState()
  const { composing, setComposing, openThread, setOpenThread } = commentState

  const selection = useFrameSelection({
    frame,
    iframeRef,
    runtimeReady,
    html,
    selected,
    editing,
    setComposing,
    setOpenThread,
  })
  const { probe, setProbe, probeAt, closeElementPopovers, closePopovers, wantedSel, shellPicked, multiPick } = selection

  const threads = useFrameComments({ frame, selected, state: commentState, selection })
  const drag = useFrameDrag({
    frame,
    surfaceRef,
    clearHover: () => clearHover(),
    closePopovers,
    closeElementPopovers,
    probeAt,
  })

  const edit = useFrameEditing({
    frame,
    iframeRef,
    surfaceRef,
    selected,
    readOnly,
    tool,
    streaming: !!stream,
    composed,
    session,
    selection,
    elementMove,
    setComposing,
    clearHover: () => clearHover(),
  })
  const { pathEdit, cropEdit, activeHit, textFormat, exitEdit } = edit
  const { dragging, shapeMoving, duping, dupKeyHeld } = drag
  const inspection = useFrameHover({
    frame,
    iframeRef,
    runtimeReady,
    runtimeDocument,
    html,
    text: tool === 'text',
    blocked:
      (tool === 'text' && !edit.canEdit) ||
      editing ||
      !!pathEdit ||
      !!cropEdit ||
      dragging ||
      elementMove.moving ||
      resizing ||
      !!frame.locked ||
      tool === 'hand' ||
      tool === 'zoom',
  })

  const { clearHover, hover, answeredAt } = inspection
  const startDrag = framePress({
    frame,
    selection,
    edit,
    elementMove,
    commentOnFrame: threads.commentOnFrame,
    clearHover,
    beginDrag: drag.beginDrag,
  })
  /* the Comment tool over the frame's name: the whole frame is outlined,
     as an element under the pointer is */
  const [nameHovered, setNameHovered] = useState(false)
  const frameCommentHover = nameHovered && tool === 'comment'
  /* a selected frame, or one with a comment thread open, takes its parts out
     of its own stacking context so its chrome (selection, an open thread) can
     paint above every frame on the page; a frame in front never covers it */
  const lifted = selected || openThread !== null || cropEdit !== null
  /* lifted, the frame's parts take its place in the stack one by one, so its
     chrome can rise above the whole page. A turned frame cannot do that: its
     wrapper's transform is a stacking context of its own whatever its
     z-index, so it keeps its place, and the whole frame rises while a thread
     or crop editor is open, since nothing in front may cover it */
  const wrapperZ = !lifted
    ? stack
    : !frame.rotation
      ? undefined
      : openThread !== null || cropEdit !== null
        ? SELECTION_CHROME_Z
        : stack
  /* Esc dismisses popovers (edit mode has its own Esc path inside the iframe) */
  useEffect(() => {
    if (!probe && !openThread) return
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') closePopovers()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [probe, openThread, closePopovers])

  useEffect(() => {
    if (!selected) {
      closePopovers()
      const s = useStore.getState()
      if (s.ctxMenu?.frameId === frame.id) s.closeCtxMenu()
    }
  }, [selected, closePopovers, frame.id])

  const onContextMenu = useFrameMenu({
    frame,
    iframeRef,
    editing,
    editingShape: !!pathEdit || !!cropEdit,
    readOnly,
    exitEdit,
    selection,
    isDocumentCurrent,
  })
  const links = useFrameLinks({
    frame,
    iframeRef,
    onFollowLink,
    hover,
    answeredAt,
    enabled: tool === 'select' && !editing && !panMode && !pathEdit && !cropEdit,
    moving: dragging || elementMove.moving || resizing,
  })

  const layerProps = { frame, drag, startDrag, tool, selected, editing, streaming: !!stream }
  const showPopover = selected && !contextMenuOpen && !elementMove.moving && (editing || (composing && !multiPick))
  const anchor = editing ? activeHit : probe

  return (
    <div
      /* the Stage reads this: a press on a locked frame is a press on the canvas */
      data-frame-locked={frame.locked ? '' : undefined}
      /* switched off while the frame is parked (useParkedFrames) */
      data-frame-box=""
      className={cn(
        'group absolute',
        stream &&
          "before:pointer-events-none before:absolute before:-inset-[3px] before:border-2 before:border-dashed before:border-[var(--editing-color,var(--brand))] before:content-[''] before:animate-[stream-pulse_1.1s_ease-in-out_infinite]",
      )}
      style={
        {
          left: frame.x,
          top: frame.y,
          width: frame.width,
          height: frame.height,
          /* the whole frame turns about its centre: surface, name, grips */
          transform: frame.rotation ? `rotate(${frame.rotation}deg)` : undefined,
          zIndex: wrapperZ,
          '--editing-color': stream?.color ?? remoteEditor?.color ?? flash?.color,
        } as React.CSSProperties
      }
      onContextMenu={onContextMenu}
    >
      {selected &&
        !shapeMoving &&
        !editing &&
        !pathEdit &&
        !cropEdit &&
        /* the badge's layer paints above the whole world, so it would sit
               on top of this frame's composer (an open thread is in a layer
               above the badges) */
        !composing &&
        (!wantedSel || shellPicked) && <FrameSizeBadge frame={frame} />}
      {/* a standalone element wears no name on the canvas, as a shape in
              Figma does not; the Layers rail names it */}
      {!isCanvasElement(frame.html) && (
        <FrameTitle
          frame={frame}
          editors={editors}
          stream={stream}
          stack={lifted ? stack : undefined}
          cursor={duping || dupKeyHeld ? DUP_CURSOR : undefined}
          onPointerDown={(e) => startDrag(e, 'title')}
          onHover={setNameHovered}
        />
      )}

      <FrameSurface
        {...layerProps}
        layoutZoom={layoutZoom}
        stack={lifted ? stack : undefined}
        surfaceRef={surfaceRef}
        iframeRef={iframeRef}
        frameDocument={frameDocument}
        links={links}
        inspection={inspection}
        enterElementEdit={edit.enterElementEdit}
        panMode={panMode}
        fileDragging={fileDragging}
        moving={elementMove.moving}
        remoteEditor={!!remoteEditor}
      />
      {/* everything drawn over the frame rather than in it: selection ring,
              element outlines, grips, comments and the text formatting bar. While
              the frame is selected the layer stacks above every frame, so a
              layer in front of this one never hides what is being worked on */}
      <FrameOverlays
        {...layerProps}
        selection={selection}
        edit={edit}
        elementMove={elementMove}
        lifted={lifted}
        readOnly={readOnly}
        flash={flash}
        frameCommentHover={frameCommentHover}
        hover={hover}
        linkHovered={!!links.linkHovered}
        resizing={resizing}
        onResizing={(on) => {
          if (on) clearHover()
          setResizing(on)
        }}
      >
        <FrameComments
          frame={frame}
          iframeRef={iframeRef}
          frameDocument={frameDocument}
          threads={threads}
          editing={editing}
          textFormat={textFormat}
          anchor={showPopover ? anchor : null}
          setProbe={setProbe}
          closePopovers={closePopovers}
        />
      </FrameOverlays>
    </div>
  )
})
