import { useMemo } from 'react'
import { useStoreWithEqualityFn } from 'zustand/traditional'
import { useStore, type State } from './store'
import { canvasPages, framePageId, pageFrames } from '../../shared/pages'
import type { ClientCanvas, Frame } from '../../shared/types'

/** The page's frames hold their current HTML here: the page is not stale (the
 *  room keeps it current), or it has no frames. A stale page is not shown, so a
 *  frame never renders from HTML this browser does not have. */
export function pageReady(state: Pick<State, 'canvas' | 'stalePages'>, pageId: string): boolean {
  const { canvas } = state
  if (!canvas || !state.stalePages[pageId]) return true
  return !canvas.frames.some((frame) => framePageId(canvas, frame) === pageId)
}

/** The frame's HTML here is current: its page is ready. A frame this canvas
 *  does not hold counts as ready, so a caller with no canvas open is not held up. */
export function frameHtmlReady(state: Pick<State, 'canvas' | 'stalePages'>, frameId: string): boolean {
  const frame = state.canvas?.frames.find((candidate) => candidate.id === frameId)
  return !frame || pageReady(state, framePageId(state.canvas!, frame))
}

/** The active page's frames, once that page is ready (none while its HTML is
 *  on its way). */
function activePageFrames(state: Pick<State, 'canvas' | 'stalePages' | 'activePageId'>): Frame[] {
  const { canvas, activePageId } = state
  if (!canvas) return []
  const pageId = activePageId ?? canvasPages(canvas)[0]!.id
  return pageReady(state, pageId) ? pageFrames(canvas, pageId) : []
}

/** The open canvas with the active page's frames (`activePageFrames`). */
function pageCanvas(state: Pick<State, 'canvas' | 'stalePages' | 'activePageId'>): ClientCanvas | null {
  return state.canvas ? { ...state.canvas, frames: activePageFrames(state) } : null
}

/* what a move, a resize or a rotation changes */
const BOX_KEYS: ReadonlySet<string> = new Set(['x', 'y', 'width', 'height', 'rotation'])

/* the same frames in the same order, differing in nothing but their boxes */
function sameButBoxes(a: Frame[], b: Frame[]): boolean {
  return a.length === b.length && a.every((frame, i) => sameButBox(frame, b[i]!))
}

function sameButBox(a: Frame, b: Frame): boolean {
  if (a === b) return true
  const fieldsOf = (frame: Frame) => Object.keys(frame) as (keyof Frame)[]
  /* both ways round, so a field one of them lacks counts as a difference */
  return [a, b].every((frame) => fieldsOf(frame).every((key) => BOX_KEYS.has(key) || a[key] === b[key]))
}

/** The active page's frames for a view that shows no frame's box, the Layers
 *  rail: the same array until a frame comes, goes, restacks or changes in
 *  anything but its position, size or rotation, so a drag or a resize does not
 *  draw it again on every step. A frame in it can be from before a move, so
 *  what acts on a frame from there takes the store's (`deleteLayers`, the
 *  frame menus). */
export function usePageFramesIgnoringBoxes(): Frame[] {
  return useStoreWithEqualityFn(useStore, activePageFrames, sameButBoxes)
}

export function usePageCanvas() {
  const canvas = useStore((s) => s.canvas)
  const activePageId = useStore((s) => s.activePageId)
  const stalePages = useStore((s) => s.stalePages)
  return useMemo(() => pageCanvas({ canvas, activePageId, stalePages }), [canvas, activePageId, stalePages])
}

export function currentPageCanvas() {
  return pageCanvas(useStore.getState())
}

/** The active page is still on its way. */
export function usePageLoading(): boolean {
  return useStore((s) => !!s.canvas && !!s.activePageId && !pageReady(s, s.activePageId))
}
