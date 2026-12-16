import { useEffect, useRef, useState } from 'react'
import type { Frame } from '../../../shared/types'
import { useCamera } from '../../lib/camera'
import { standaloneSelector } from '../../lib/layerEdits'
import { documentRect } from '../../lib/frameBleed'
import { FrameContextMenu } from '../FrameContextMenu'
import { ElementContextMenu, type LiveHit } from '../ElementContextMenu'
import { ContextMenuContent, ContextMenuItem, useContextMenu } from '../ui/context-menu'
import { FRAME_COMMENT_SELECTOR } from '../../../shared/comments'
import { useT } from '../../lib/i18n'
import { requestFrame } from '../../lib/frameBridge'
import { pickedSelectors, useStore } from '../../lib/store'
import type { ProbeHit } from './frameProbe'
import type { useFrameSelection } from './useFrameSelection'

interface MenuOptions {
  frame: Frame
  iframeRef: React.RefObject<HTMLIFrameElement | null>
  editing: boolean
  editingShape: boolean
  readOnly: boolean
  exitEdit: () => void
  selection: ReturnType<typeof useFrameSelection>
  isDocumentCurrent: (html: string) => boolean
}

export function useFrameMenu({
  frame,
  iframeRef,
  editing,
  editingShape,
  readOnly,
  exitEdit,
  selection,
  isDocumentCurrent,
}: MenuOptions) {
  const { probe, setProbe, closePopovers, closeElementPopovers } = selection
  const t = useT()
  const [menuTarget, setMenuTarget] = useState<
    'frame' | 'loading' | { selector: string | null; html: string; hit?: LiveHit }
  >('frame')
  const [menuProbe, setMenuProbe] = useState<{ request: number; html: string; x: number; y: number } | null>(null)
  const menuKind = useRef<'frame' | 'element'>('frame')
  /* the element a reader had picked when they opened the frame menu, which
     is the only menu they get: its link is offered there */
  const [menuElement, setMenuElement] = useState<ProbeHit | null>(null)
  const menuRequest = useRef(0)
  /* where the last right-click landed, in screen coordinates: Paste drops the
     frame there, and the menu's own box is not that point once Radix has
     flipped or shifted it away from a viewport edge */
  const menuAt = useRef({ x: 0, y: 0 })

  useEffect(() => {
    // The request also distinguishes a return to previously rendered HTML
    // while a newer document is still being delivered.
    if (!menuProbe || !isDocumentCurrent(menuProbe.html) || frame.html !== menuProbe.html) return
    let cancelled = false
    /* a multi-pick goes along: a right-click inside one of its layers is that
       layer's, so the pick is kept. A single pick is not: the menu targets the
       layer under the pointer, a cell inside a picked row included */
    const now = useStore.getState()
    const picks = now.selectedElement?.frameId === frame.id ? pickedSelectors(now) : []
    const selected = picks.length > 1 ? picks : []
    void requestFrame(frame.id, 'doop:context-hit', { x: menuProbe.x, y: menuProbe.y, selected }).then((reply) => {
      const store = useStore.getState()
      const live = store.canvas?.frames.find((f) => f.id === frame.id)
      if (cancelled || menuProbe.request !== menuRequest.current || store.ctxMenu?.frameId !== frame.id) return
      const hit = live?.html === menuProbe.html ? (reply?.hit ?? null) : null
      setMenuTarget({
        selector: hit?.selector ?? null,
        html: menuProbe.html,
        ...(hit ? { hit: { snippet: hit.snippet, ...(hit.elementId ? { elementId: hit.elementId } : {}) } } : {}),
      })
      setMenuProbe(null)
      /* a right-click inside a multi-pick keeps the pick, the clicked layer
         its primary, so the menu's commands act on all of it */
      const picked = store.selectedElement?.frameId === frame.id ? pickedSelectors(store) : []
      const standalone = live ? standaloneSelector(live) : null
      const wasSelected = store.selectedIds.includes(frame.id)
      const others = wasSelected && store.selectedIds.length > 1
      /* a shape among several selected keeps them all, as its Layers row does */
      if (hit && standalone === hit.selector && others) {
        setProbe(hit)
        return
      }
      /* a shape on the canvas is its frame: the right-click selects it, so a
         stale frame selection is not what Move to page or Group act on, and a
         layer inside one (a group's) narrows the selection to its frame, so
         the menu acts on that layer alone */
      if (hit && standalone && (!wasSelected || others)) store.select(frame.id)
      if (hit && picked.length > 1 && picked.includes(hit.selector)) {
        store.pickElements(frame.id, [...picked.filter((s) => s !== hit.selector), hit.selector])
      } else if (hit) store.setSelectedElement({ frameId: frame.id, selector: hit.selector })
      else {
        /* nothing under the pointer: the pick goes, and its panel with it */
        store.pickElement(null)
      }
      /* set over the pick just made, which it shows */
      setProbe(hit ?? null)
    })
    return () => {
      cancelled = true
    }
  }, [menuProbe, isDocumentCurrent, frame.html, frame.id, setProbe])
  const openMenu = useContextMenu(
    () =>
      menuTarget === 'frame' ? (
        <FrameContextMenu frame={frame} at={menuAt} element={menuElement ?? undefined} />
      ) : (menuProbe && menuProbe.html !== frame.html) ||
        (typeof menuTarget === 'object' && menuTarget.html !== frame.html) ? (
        <ContextMenuContent>
          <ContextMenuItem disabled>{t('stage.frameChanged')}</ContextMenuItem>
        </ContextMenuContent>
      ) : menuTarget === 'loading' ? (
        <ContextMenuContent>
          <ContextMenuItem disabled>{t('stage.findingElement')}</ContextMenuItem>
        </ContextMenuContent>
      ) : (
        <ElementContextMenu frame={frame} selector={menuTarget.selector} hit={menuTarget.hit} />
      ),
    {
      onOpenChange: (open) => {
        const store = useStore.getState()
        if (!open) {
          menuRequest.current++
          setMenuProbe(null)
          return store.closeCtxMenu()
        }
        /* deferPanel: when this right-click is what selects the frame, the
           Inspector waits until the menu closes — it must not slide in
           underneath the menu the user just opened */
        const alreadySelected = store.selectedIds.includes(frame.id)
        const elementMenu = menuKind.current === 'element'
        /* a right-click inside a group keeps the group, so Delete takes all;
           a shape on the canvas is a frame of the group, whichever menu */
        if (!alreadySelected || (elementMenu && !standaloneSelector(frame))) store.select(frame.id)
        /* the element menu keeps the pick and its outline until its hit
           answers: a right-click inside a multi-pick keeps it (the hit's
           effect above decides) */
        if (elementMenu) closeElementPopovers()
        else {
          closePopovers()
          store.pickElement(null)
        }
        store.openCtxMenu({ frameId: frame.id, deferPanel: !alreadySelected })
      },
    },
  )

  return function onContextMenu(e: React.MouseEvent<HTMLDivElement>) {
    menuAt.current = { x: e.clientX, y: e.clientY }
    const target = e.target as HTMLElement
    const request = ++menuRequest.current
    /* the element menu only edits layers; a reader gets the frame
               menu's read-only half (copy, links, export, history) anywhere */
    if (target.closest('[data-frame-title]') || readOnly) {
      if (editing) exitEdit()
      menuKind.current = 'frame'
      setMenuTarget('frame')
      setMenuElement(readOnly && probe && probe.selector !== FRAME_COMMENT_SELECTOR ? probe : null)
      setMenuProbe(null)
      return openMenu(e)
    }
    const surface = target.closest('[data-frame-surface]')
    /* no claim, no menu: not the background's either */
    if (!surface || editing || editingShape) return
    menuKind.current = 'element'
    setMenuTarget('loading')
    const rect = documentRect(iframeRef.current) ?? surface.getBoundingClientRect()
    const zoom = useCamera.getState().viewport.zoom
    setMenuProbe({
      request,
      html: frame.html,
      x: (e.clientX - rect.left) / zoom,
      y: (e.clientY - rect.top) / zoom,
    })
    openMenu(e)
  }
}
