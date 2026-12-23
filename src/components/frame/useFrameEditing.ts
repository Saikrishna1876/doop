import { linkedLayers } from '../../lib/layerTargets'
import { setTextEditor, setOpenTextEdit } from '../../lib/textToolTarget'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { Frame } from '../../../shared/types'
import { useCamera } from '../../lib/camera'
import { documentRect } from '../../lib/frameBleed'
import { loadPathEdit, type PathEditSource } from '../../lib/pathEditing'
import { onFrameMessage, postToFrame, requestFrame } from '../../lib/frameBridge'
import type { TextFormatState } from '../../lib/richText'
import { pickedHere, type ProbeHit } from './frameProbe'
import { useStore } from '../../lib/store'
import type { Tool } from '../../lib/tools'
import { loadImageCrop, type ImageCropSource } from '../ImageCropEditor'
import type { useElementMove } from '../ElementMove'
import type { useFrameSelection } from './useFrameSelection'

export function useFrameEditSession() {
  const [editing, setEditing] = useState(false)
  /* after exiting edit mode, hold renders until the final serialized HTML
     lands in the store — otherwise a stale post would morph the edit away */
  const [suspendPost, setSuspendPost] = useState(false)

  return { editing, setEditing, suspendPost, setSuspendPost }
}

interface EditOptions {
  frame: Frame
  iframeRef: React.RefObject<HTMLIFrameElement | null>
  surfaceRef: React.RefObject<HTMLDivElement | null>
  selected: boolean
  readOnly: boolean
  tool: Tool
  streaming: boolean
  composed: string
  session: ReturnType<typeof useFrameEditSession>
  selection: ReturnType<typeof useFrameSelection>
  elementMove: Pick<ReturnType<typeof useElementMove>, 'press'>
  setComposing: (value: boolean) => void
  clearHover: () => void
}

export function useFrameEditing({
  frame,
  iframeRef,
  surfaceRef,
  selected,
  readOnly,
  tool,
  streaming,
  composed,
  session,
  selection,
  elementMove,
  setComposing,
  clearHover,
}: EditOptions) {
  const { editing, setEditing, setSuspendPost } = session
  const { setProbe, setProbeState, cancelProbe, probeForEdit, closePopovers, closeElementPopovers } = selection
  const select = useStore((s) => s.select)
  const [pathEdit, setPathEdit] = useState<PathEditSource | null>(null)
  const [cropEdit, setCropEdit] = useState<ImageCropSource | null>(null)
  const editRequest = useRef(0)
  const closePathEdit = useCallback(() => {
    editRequest.current++
    setPathEdit(null)
  }, [])
  const closeCropEdit = useCallback(() => {
    editRequest.current++
    setCropEdit(null)
  }, [])
  /* element selected for text editing inside the iframe (edit mode only) */
  const [activeHit, setActiveHit] = useState<ProbeHit | null>(null)
  const [textFormat, setTextFormat] = useState<TextFormatState>({})
  const activeSelRef = useRef<string | null>(null)

  useEffect(() => {
    return onFrameMessage(
      () => iframeRef.current?.contentWindow,
      (message) => {
        if (message.type === 'doop:text-state') setTextFormat(message.state ?? {})
        if (message.type !== 'doop:active') return
        const hit = message.hit ?? null
        /* rect refreshes for the same element keep the composer open;
           switching elements (or deselecting) closes it */
        const moved = (hit?.selector ?? null) !== activeSelRef.current
        if (moved) {
          setComposing(false)
          setTextFormat({})
        }
        activeSelRef.current = hit?.selector ?? null
        setActiveHit(hit)
        /* Editing retains an element selection for its Design/HTML panel.
           Moving the caret to another text element updates that selection;
           leaving edit mode keeps the last element selected. A refresh for
           the same element (a save while editing) only updates its outline,
           so it can't take back a pick made in Layers meanwhile. */
        if (hit && moved) setProbe(hit)
        else if (hit) setProbeState((p) => (p?.selector === hit.selector ? hit : p))
      },
    )
  }, [iframeRef, setProbe, setProbeState, setComposing])

  /* ---- inline text editing ---- */
  /* a script in the document it shows, a component's framework script included */
  const canEdit = !!frame.html && !streaming && !frame.locked && !readOnly && !/<script/i.test(composed)

  /* `selected`: the picked layers to go in from, the ones picked now unless given */
  async function enterGroup(at: { x: number; y: number }, selected = pickedHere(frame.id)): Promise<boolean> {
    if (!selected.length) return false
    /* the double-click's own second press; a press started while the frame answers is another */
    const press = elementMove.press()
    const reply = await requestFrame(frame.id, 'doop:enter-group', { ...at, selected })
    const hit = reply?.hit
    if (!hit || typeof hit.selector !== 'string') return false
    /* the pending single-click probe would put the group back */
    cancelProbe()
    /* so would the double-click's own second press, when its hit test (asked
       with the group still picked) answers after this */
    press?.cancel()
    useStore.getState().pickElement({ frameId: frame.id, selector: hit.selector })
    setProbe({ ...hit, point: at })
    return true
  }

  async function openImageCrop(where: { x: number; y: number } | { selector: string }) {
    if (!frame.html || streaming || frame.locked || readOnly || pathEdit || cropEdit) return false
    if (editing) exitEdit()
    const request = ++editRequest.current
    const canvasId = useStore.getState().canvas?.id
    const pageId = useStore.getState().activePageId
    const crop = await loadImageCrop(frame, where)
    const state = useStore.getState()
    const live = state.canvas?.frames.find((f) => f.id === frame.id)
    if (
      !crop ||
      linkedLayers(frame, [crop.selector]) ||
      request !== editRequest.current ||
      state.canvas?.id !== canvasId ||
      state.activePageId !== pageId ||
      state.tool !== 'select' ||
      live?.html !== frame.html ||
      live.locked ||
      live.hidden
    ) {
      return false
    }
    select(frame.id)
    closePopovers()
    clearHover()
    setCropEdit(crop)
    return true
  }

  const cropRequest = useStore((s) => (s.cropRequest?.frameId === frame.id ? s.cropRequest : null))
  const openImageCropRef = useRef(openImageCrop)
  useEffect(() => {
    openImageCropRef.current = openImageCrop
  })
  useEffect(() => {
    if (!cropRequest) return
    useStore.getState().clearCropRequest()
    if (useStore.getState().tool !== 'select') useStore.getState().setTool('select')
    void openImageCropRef.current({ selector: cropRequest.selector })
  }, [cropRequest])

  async function enterElementEdit(where: { x: number; y: number } | { selector: string }) {
    if (
      !frame.html ||
      streaming ||
      frame.locked ||
      readOnly ||
      editing ||
      pathEdit ||
      cropEdit ||
      useStore.getState().tool !== 'select'
    )
      return
    const request = ++editRequest.current
    const press = elementMove.press()
    /* a double-click on a picked group goes into it, as in a design tool */
    if ('x' in where && (await enterGroup(where))) return
    const canvasId = useStore.getState().canvas?.id
    const pageId = useStore.getState().activePageId
    const path = await loadPathEdit(frame, where)
    // The path can answer before the second press selects its frame. A later
    // selection of the same frame must not revive a cancelled double-click.
    if (path && !selected && press && !(await press.selectionHandled)) return
    const state = useStore.getState()
    const live = state.canvas?.frames.find((f) => f.id === frame.id)
    if (
      request !== editRequest.current ||
      state.canvas?.id !== canvasId ||
      state.activePageId !== pageId ||
      state.tool !== 'select' ||
      !state.selectedIds.includes(frame.id) ||
      live?.html !== frame.html ||
      live.locked ||
      live.hidden
    )
      return
    if (path) {
      if (linkedLayers(frame, [path.selector])) return
      select(frame.id)
      closePopovers()
      clearHover()
      setPathEdit(path)
      return
    }
    const crop = await loadImageCrop(frame, where)
    const afterCropState = useStore.getState()
    const afterCropLive = afterCropState.canvas?.frames.find((f) => f.id === frame.id)
    if (
      request !== editRequest.current ||
      afterCropState.canvas?.id !== canvasId ||
      afterCropState.activePageId !== pageId ||
      afterCropState.tool !== 'select' ||
      !afterCropState.selectedIds.includes(frame.id) ||
      afterCropLive?.html !== frame.html ||
      afterCropLive.locked ||
      afterCropLive.hidden
    )
      return
    if (crop) {
      if (linkedLayers(frame, [crop.selector])) return
      select(frame.id)
      closePopovers()
      clearHover()
      setCropEdit(crop)
    } else if (canEdit) enterEdit('x' in where ? where : undefined)
  }

  const textTool = tool === 'text'
  useEffect(() => {
    if (!textTool || !canEdit) return
    setTextEditor(frame.id, (at) => enterEdit(at, true))
    return () => setTextEditor(frame.id, null)
  })
  useEffect(() => {
    if (!editing) return
    setOpenTextEdit(frame.id, exitEdit)
    return () => setOpenTextEdit(frame.id, null)
  })

  function enterEdit(at?: { x: number; y: number }, caret = false) {
    select(frame.id)
    closeElementPopovers()
    clearHover()
    /* A fast double-click can precede the delayed single-click probe.
       Resolve its element now so the properties panel opens in that case too. */
    if (at) probeForEdit(at)
    setEditing(true)
    /* the keyboard goes to the frame's document, so the next keys type into
       the text rather than reach the canvas's shortcuts (T, R, …). The
       double-click landed on the shield, out here: the sandboxed document
       had no click of its own, and without one the browser does not
       reliably let its own focus() on the text take the page's keyboard.
       The page can hand it over. */
    iframeRef.current?.focus({ preventScroll: true })
    /* the point goes along so the runtime edits the text under it straight
       away, all of it selected, as a double-click does in Figma */
    postToFrame(iframeRef.current?.contentWindow, {
      type: 'doop:edit',
      on: true,
      x: at?.x,
      y: at?.y,
      caret,
      protectInstances: !!useStore.getState().canvas?.propertyWriter,
    })
  }
  /* focus held by the frame's document (a text edit) comes back to the page,
     so the canvas's keyboard shortcuts hear the next key */
  const reclaimFocus = useCallback(() => {
    const iframe = iframeRef.current
    if (iframe && document.activeElement === iframe) iframe.blur()
  }, [iframeRef])
  /* The runtime queues its final edit before acknowledging settle on the
     same port. Only the latest exit can release the hold. The bridge also
     resolves the request if the runtime disappears. */
  const latestExit = useRef(0)
  const settleEdit = useCallback(() => {
    const exit = ++latestExit.current
    setSuspendPost(true)
    void requestFrame(frame.id, 'doop:settle', {}).then(() => {
      if (latestExit.current === exit) setSuspendPost(false)
    })
  }, [frame.id, setSuspendPost])
  function exitEdit() {
    postToFrame(iframeRef.current?.contentWindow, { type: 'doop:edit', on: false })
    reclaimFocus()
    setEditing(false)
    if (useStore.getState().tool === 'text') useStore.getState().setTool('select')
    setActiveHit(null)
    setComposing(false)
    activeSelRef.current = null
    settleEdit()
  }

  /* switching to Hand or Comment ends a text-edit session: both put the
     shield back over the document, and a comment click has to probe the
     frame, which an open edit blocks. The iframe is told to leave edit mode
     too, so this is a sync with it rather than a state reset. */
  useEffect(() => {
    if (editing && tool !== 'select' && !textTool) exitEdit()
  }, [tool]) // oxlint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    return onFrameMessage(
      () => iframeRef.current?.contentWindow,
      (message) => {
        if (message.type === 'doop:edit-esc') {
          setEditing(false)
          if (useStore.getState().tool === 'text') useStore.getState().setTool('select')
          /* the keyboard was in the frame's document while the text was being
           edited; it stays there after Escape unless the frame lets go, and
           the canvas's own shortcuts (⌫ on the still-selected element, a
           tool letter) listen on this window */
          reclaimFocus()
          settleEdit()
        }
        if (message.type === 'doop:context-menu') {
          const { x, y } = message
          // Let the final text save and edit-mode exit render before opening.
          window.requestAnimationFrame(() => {
            const surface = surfaceRef.current
            if (!surface) return
            const rect = documentRect(iframeRef.current) ?? surface.getBoundingClientRect()
            const zoom = useCamera.getState().viewport.zoom
            surface.dispatchEvent(
              new MouseEvent('contextmenu', {
                bubbles: true,
                cancelable: true,
                button: 2,
                clientX: rect.left + x * zoom,
                clientY: rect.top + y * zoom,
              }),
            )
          })
        }
      },
    )
  }, [frame.id, iframeRef, surfaceRef, setEditing, settleEdit, reclaimFocus])

  /* deselecting the frame ends the edit session. Selection lives in the
     store and the iframe has to be told, so this is a sync with an external
     system rather than derived state. */
  useEffect(() => {
    if (!selected && editing) exitEdit()
  }, [selected]) // oxlint-disable-line react-hooks/exhaustive-deps
  /* so does a lock arriving from a collaborator (or an agent) mid-session:
     what was typed so far is flushed by the exit, nothing more lands */
  useEffect(() => {
    if ((frame.locked || readOnly) && editing) exitEdit()
  }, [frame.locked, readOnly]) // oxlint-disable-line react-hooks/exhaustive-deps

  return {
    canEdit,
    pathEdit,
    cropEdit,
    closePathEdit,
    closeCropEdit,
    activeHit,
    textFormat,
    enterGroup,
    enterElementEdit,
    exitEdit,
  }
}
