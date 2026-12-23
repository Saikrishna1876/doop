import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { FRAME_COMMENT_SELECTOR } from '../../../shared/comments'
import type { Frame } from '../../../shared/types'
import type { FrameRequests } from '../../frame-runtime/protocol'
import { askFrameWindow } from '../../lib/frameBridge'
import { t as translate } from '../../lib/i18n'
import { isLayerLocked, standaloneSelector } from '../../lib/layerEdits'
import { pickedSelectors, useStore } from '../../lib/store'
import { frameCommentHit, locate, pickedHere, type ProbeHit } from './frameProbe'

/* what a surface click's probe is for; see `probeIntent` */
type ProbeIntent = 'pick' | 'comment' | 'toggle'

interface SelectionOptions {
  frame: Frame
  iframeRef: React.RefObject<HTMLIFrameElement | null>
  runtimeReady: boolean
  html: string
  selected: boolean
  editing: boolean
  setComposing: (value: boolean) => void
}

export function useFrameSelection({
  frame,
  iframeRef,
  runtimeReady,
  html,
  selected,
  editing,
  setComposing,
}: SelectionOptions) {
  const [probe, setProbeState] = useState<ProbeHit | null>(null)
  /* the store's pick when the probe was last set: the probe is only written
     back into the store (see below) while that pick still stands */
  const probedOver = useRef<{ frameId: string; selector: string } | null>(null)
  /** Show `hit` as this frame's probe. Only from an event or a reply, never
   *  during render: it notes the store's pick it was set over. */
  const setProbe = useCallback((hit: ProbeHit | null) => {
    probedOver.current = useStore.getState().selectedElement
    setProbeState(hit)
  }, [])
  const probeReq = useRef(0)
  const probeTimer = useRef<number | null>(null)
  /* what the pending probe is for: picking the element, (Comment tool) a
     composer opened straight away on the hit, or (⇧-click) adding the hit
     to the picked set or dropping it */
  const probeIntent = useRef<ProbeIntent>('pick')
  /* the design-space point the pending probe asks about */
  const probePoint = useRef({ x: 0, y: 0 })
  const cancelProbe = useCallback(() => {
    probeReq.current += 1
    if (probeTimer.current !== null) {
      window.clearTimeout(probeTimer.current)
      probeTimer.current = null
    }
  }, [])

  /* everything hanging off the picked element except the pick itself */
  const closeElementPopovers = useCallback(() => {
    cancelProbe()
    setComposing(false)
  }, [cancelProbe, setComposing])

  const closePopovers = useCallback(() => {
    closeElementPopovers()
    setProbe(null)
  }, [closeElementPopovers, setProbe])

  /* delayed slightly so the second click of a double-click (→ edit mode)
     cancels it instead of flashing the pick; a comment click has no
     double-click to wait out, so it probes at once */
  function probeAt(x: number, y: number, intent: ProbeIntent = 'pick') {
    if (!frame.html || editing) return
    /* A click that selected several frames is already done. Picking a
       layer would give it priority over the whole selection. */
    const { selectedIds } = useStore.getState()
    if (intent !== 'comment' && (selectedIds.length !== 1 || selectedIds[0] !== frame.id)) return
    /* the current pick stays until the probe answers: clearing it here would
       close the element panel and reopen it a beat later on the next
       element. A probe that hits nothing clears it then. */
    closeElementPopovers()
    probeIntent.current = intent
    probePoint.current = { x, y }
    probeTimer.current = window.setTimeout(
      () => {
        probeTimer.current = null
        /* a click picks a group as a whole; the Comment tool pins to what is under it */
        askProbe({ x, y, grouped: intent !== 'comment', selected: pickedHere(frame.id) }, selectedIds)
      },
      intent === 'pick' ? 250 : 0,
    )
  }

  /** Hit-test the document for the probe; only the latest probe's answer
   *  lands (cancelProbe drops the one in flight). */
  function askProbe(at: FrameRequests['doop:probe']['send'], selectedIds = useStore.getState().selectedIds) {
    const request = ++probeReq.current
    const win = iframeRef.current?.contentWindow
    if (!win) return
    void askFrameWindow(win, 'doop:probe', at).then((reply) => {
      /* A click in another frame can change the selection while this
         frame's timer or request is pending, without cancelling its probe. */
      if (!reply || request !== probeReq.current || selectedIds !== useStore.getState().selectedIds) return
      const probed = reply.hit
      /* the Comment tool on the frame's own background comments on the frame */
      const point = probePoint.current
      const hit = probed
        ? { ...probed, point }
        : probeIntent.current === 'comment'
          ? frameCommentHit(point.x, point.y)
          : null
      if (probeIntent.current === 'toggle') {
        /* the store moves the primary; the frame resolves it like a Layers pick */
        if (hit) useStore.getState().toggleElement({ frameId: frame.id, selector: hit.selector })
        return
      }
      /* a plain click on one of several picked elements leaves it alone picked */
      if (hit && probeIntent.current === 'pick')
        useStore.getState().pickElement({ frameId: frame.id, selector: hit.selector }, true)
      setProbe(hit)
      /* the Comment tool opens the composer on the hit */
      if (hit && probeIntent.current === 'comment') {
        setComposing(true)
      }
    })
  }

  /* the selection outline follows its element across html updates (streams,
     agent edits) the same way pins do */
  const probeSel = probe?.selector ?? null
  useEffect(() => {
    if (!runtimeReady || !probeSel || probeSel === FRAME_COMMENT_SELECTOR) return
    /* Refresh both the outline and handle eligibility after style edits. */
    locate(iframeRef.current, probeSel, (found) =>
      setProbeState((p) => {
        if (!p || p.selector !== found.selector) return p
        if (!found.rect) return null
        return {
          ...p,
          rect: found.rect,
          sizable: found.sizable === true,
          rotation: typeof found.rotation === 'number' ? found.rotation : 0,
          ...(found.box ? { box: found.box } : {}),
        }
      }),
    )
  }, [runtimeReady, html, probeSel, iframeRef])
  /* Resets of the probe are queued from layout effects, not made during
     render as other derived state is: the runtime's replies refresh the
     probe through updater functions, and when React has skipped a queued
     updater for a lower-priority lane it later replays it from the state
     before it. A reset made during render is not in that queue, so the
     replay brought the stale probe back and the effect below re-picked the
     element a link or a deselect had just cleared (pageCanvas.browser). An
     update queued from an effect is replayed in order, after the refresh. */
  /* deselecting the frame drops its element selection too, so a stale
     outline never reappears when the frame is picked again */
  useLayoutEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- queued on purpose, see above
    if (!selected) setProbeState(null)
  }, [selected])
  /* the outlined element is shared with the Layers panel through the store:
     what is probed here is picked (which also opens its properties panel,
     the same as a click on its Layers row), and a row picked there is
     resolved into a probe by asking the runtime for the element behind the
     selector */
  const previousProbe = useRef<string | null>(null)
  useEffect(() => {
    const previous = previousProbe.current
    previousProbe.current = probeSel
    const cur = useStore.getState().selectedElement
    if (probeSel === FRAME_COMMENT_SELECTOR) {
      /* a comment on the whole frame is no element pick: `body` in the
         selection would hand Delete, Duplicate and the Design panel the
         frame's entire document */
      if (cur?.frameId === frame.id) useStore.getState().setSelectedElement(null)
    } else if (probeSel) {
      /* the store picked again after this probe was set (⌘G picks the group
         it made, a Layers row its layer): that pick is the newer one, and the
         frame resolves it into a probe of its own. A reply that set the probe
         just before must not take it back. */
      const over = probedOver.current
      if (cur?.frameId !== over?.frameId || cur?.selector !== over?.selector) return
      const el = { frameId: frame.id, selector: probeSel }
      /* the Comment tool outlines the element without sliding its properties panel in */
      if (useStore.getState().tool === 'comment') useStore.getState().setSelectedElement(el)
      else useStore.getState().pickElement(el)
    } else if (previous && cur?.frameId === frame.id && cur.selector === previous) {
      /* Only clear a probe we actually removed. A link or Layers pick can
         select an element before this frame has mounted its runtime. */
      useStore.getState().pickElement(null)
    }
  }, [probeSel, frame.id])
  const wantedSel = useStore((s) => (s.selectedElement?.frameId === frame.id ? s.selectedElement.selector : null))
  /* a standalone element is one thing on the canvas, its shape filling its
     shell: picking that shape (a click, its Layers row) keeps the shell's
     ring, grips and size badge, which size the shape with it, and never
     dresses the shape in a second outline and grips of its own, which would
     size it inside a shell that stays put */
  const shellSel = useMemo(() => standaloneSelector(frame), [frame])
  const shellPicked = !!wantedSel && wantedSel === shellSel
  /* the shape's own layer lock holds the shell's grips too: a resize of the
     shell is a resize of the locked shape */
  const shellLocked = useMemo(() => !!shellSel && isLayerLocked(frame, shellSel), [frame, shellSel])
  /* Returning to a frame-only link (or closing the element panel) also
     removes the previous element's outline. */
  useLayoutEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- queued on purpose, see above
    if (!wantedSel) setProbeState((p) => (p?.selector === FRAME_COMMENT_SELECTOR ? p : null))
  }, [wantedSel])
  /* the rest of a multi-element pick: each is outlined like the primary,
     re-located whenever the document changes. A string key keeps the
     selection identity-stable, so memo holds. */
  const pickedKey = useStore((s) =>
    s.selectedElement?.frameId === frame.id ? JSON.stringify(pickedSelectors(s)) : '[]',
  )
  const picked = JSON.parse(pickedKey) as string[]
  const multiPick = picked.length > 1
  const [pickRects, setPickRects] = useState<Record<string, ProbeHit['rect'] | null>>({})
  useEffect(() => {
    if (!runtimeReady) return
    for (const selector of JSON.parse(pickedKey) as string[]) {
      locate(iframeRef.current, selector, ({ rect }) => setPickRects((m) => ({ ...m, [selector]: rect })))
    }
  }, [runtimeReady, html, pickedKey, iframeRef])
  const selectReq = useRef(0)
  const selectSel = useRef<string | null>(null)
  /* a frame that is gone (a page switch) takes no answer still on its way:
     a probe or a select landing now would pick on a page no longer shown */
  useEffect(() => {
    const probes = probeReq
    const selects = selectReq
    return () => {
      probes.current += 1
      selects.current += 1
    }
  }, [])
  useEffect(() => {
    // A new drawing can be selected before throttled HTML reaches the iframe.
    // Wait for that document before asking it to locate the new layer.
    if (!runtimeReady || !wantedSel || wantedSel === probeSel || html !== frame.html) return
    /* a surface click clears the probe, and the effect above has just cleared
       the store to match — but this render still carries the old selector.
       Re-selecting it here would resurrect the previous element and (via the
       select-result's closePopovers) cancel the pending click probe, so only
       a selection that is still live in the store (a Layers row pick) is
       resolved into a probe. A request already in flight for the old
       selector is dropped for the same reason. */
    const live = useStore.getState().selectedElement
    const request = ++selectReq.current
    if (live?.frameId !== frame.id || live.selector !== wantedSel) return
    /* a pick made elsewhere (a Layers row, ⌘G's new group, a drag) is newer
       than a click still waiting on its hit test: that reply must not land
       after it and take it back, so the click's probe is dropped now rather
       than when this select answers */
    cancelProbe()
    selectSel.current = wantedSel
    const win = iframeRef.current?.contentWindow
    if (!win) return
    void askFrameWindow(win, 'doop:select', { selector: wantedSel }).then((reply) => {
      if (!reply || request !== selectReq.current) return
      /* the answer is only acted on while the asked-for element is still
         the live selection — a surface click in the meantime has moved on */
      const now = useStore.getState().selectedElement
      if (now?.frameId !== frame.id || now.selector !== selectSel.current) return
      const hit = reply.hit
      closePopovers()
      if (hit) {
        setProbe(hit)
        /* an element link names the element by id; from here on the
           selection speaks the positional path the Layers panel knows */
        if (hit.selector !== now.selector)
          useStore.getState().pickElement({ frameId: frame.id, selector: hit.selector })
      } else {
        /* The live document is authoritative for linked elements and
           Layers picks, including nodes created or removed by scripts. */
        const s = useStore.getState()
        s.pickElement(null)
        s.setInspectorOpen(true)
        s.pushNotice(translate('stage.elementGone'))
      }
    })
  }, [runtimeReady, wantedSel, probeSel, frame.id, html, frame.html, iframeRef, cancelProbe, closePopovers, setProbe])

  function probeForEdit(at: { x: number; y: number }) {
    probeIntent.current = 'pick'
    askProbe({ x: at.x, y: at.y, grouped: true, selected: pickedHere(frame.id) })
  }
  return {
    probe,
    setProbe,
    setProbeState,
    probeAt,
    probeForEdit,
    cancelProbe,
    closeElementPopovers,
    closePopovers,
    wantedSel,
    shellSel,
    shellPicked,
    shellLocked,
    picked,
    multiPick,
    pickRects,
  }
}
