import { sourceOf } from '../../shared/frameCompose'
import { framePageId } from '../../shared/pages'
import type { WireFrame } from '../../shared/types'
import { useCamera } from './camera'
import { editorSession } from './editorSession'
import { FrameRenderer } from './frameRenderer'
import { useFrameSaves } from './frameSaves'
import { readWindow, viewportOrder } from './frameWindow'
import { hasLocalEdit, onLocalEditSettled } from './localEdits'
import { useStore } from './store'

type Demand = { pages: ReadonlyMap<string, number>; shown: ReadonlyMap<number, readonly string[]> }
const empty = [] as const
function protectedIds() {
  const ids = new Set(Object.keys(useFrameSaves.getState().pending))
  const session = editorSession()
  // Inspector commands have their own draft store and do not replace
  // HTML optimistically. They can be waiting for newer metadata to settle.
  for (const id of session.instanceEdits.keys()) ids.delete(id)
  return ids
}

type Request = { ids: string[]; controller: AbortController }

const BATCH_SIZE = 12
// Hundreds of unfinished iframe loads can block even the next page's documents.
// Allow two batches to start together. A missing acknowledgement must never
// hold up the rest of the page indefinitely.
function busyStartingFrames(starts: ReadonlyMap<string, number>) {
  const cutoff = performance.now() - 3000
  let count = 0
  for (const time of starts.values()) if (time > cutoff && ++count >= 2 * BATCH_SIZE) return true
  return false
}

export function startViewportReads(canvasId: string, demand: Demand, failed: () => void) {
  const renderer = new FrameRenderer()
  const snapshots = new Set<string>()
  let flight: Request | undefined
  let stopped = false
  let misses = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function schedule() {
    if (stopped || timer !== undefined) return
    timer = setTimeout(tick, 32)
  }
  function cancel() {
    const pending = flight
    flight = undefined
    pending?.controller.abort()
  }
  function invalidate(ids: readonly string[]) {
    if (!ids.length) return
    const pendingFrames = { ...useStore.getState().pendingFrames }
    for (const id of ids) {
      snapshots.delete(id)
      pendingFrames[id] = true
      if (flight?.ids.includes(id)) cancel()
    }
    useStore.setState({ pendingFrames })
    schedule()
  }

  function tick() {
    timer = undefined
    const state = useStore.getState()
    const { canvas } = state
    if (stopped || canvas?.id !== canvasId) return
    const protectedFrames = protectedIds()
    const keep = new Set<string>(session.instanceEdits.keys())
    if (state.selectedId) keep.add(state.selectedId)
    for (const ids of demand.shown.values()) for (const id of ids) keep.add(id)
    // Source text lives separately from the canonical document. Pin it,
    // but let the document recover after a refused or failed save.
    for (const [id, draft] of Object.entries(session.htmlDrafts.getState())) if (draft.state === 'dirty') keep.add(id)
    for (const draft of Object.values(session.propertyDrafts.getState())) keep.add(draft.command.frameId)
    for (const id of state.selectedIds) keep.add(id)
    // Keep every document on the active page. Sample the camera between
    // batches to prioritize new reads without evicting or cancelling on pan.
    const waiting = []
    for (const f of canvas.frames) {
      const page = framePageId(canvas, f)
      if (demand.pages.has(page) || hasLocalEdit(f.id) || protectedFrames.has(f.id)) keep.add(f.id)
      else if (page === state.activePageId) {
        if (state.pendingFrames[f.id]) waiting.push(f)
        else keep.add(f.id)
      }
    }
    // Only defer automatic reads. Selections and explicit requests still get
    // their documents, and a pending stream keeps its current snapshot.
    const paused = waiting.length > 0 && busyStartingFrames(session.startingFrames)
    const priority = paused ? [...keep] : undefined
    if (paused) {
      for (const f of waiting) if (!f.hidden) keep.add(f.id)
      schedule()
    } else {
      const order = viewportOrder(waiting, useCamera.getState().viewport, window.innerWidth, window.innerHeight)
      for (const id of order) keep.add(id)
    }
    const drop = canvas.frames.filter((f) => !keep.has(f.id) && (!state.pendingFrames[f.id] || f.html !== ''))
    if (drop.length) {
      const pendingFrames = { ...state.pendingFrames }
      for (const frame of drop) {
        pendingFrames[frame.id] = true
        snapshots.delete(frame.id)
        session.references.delete(frame.id)
      }
      const frames = canvas.frames.map((frame) => (keep.has(frame.id) || !frame.html ? frame : { ...frame, html: '' }))
      useStore.setState({ canvas: { ...canvas, frames }, pendingFrames })
    }
    if (flight) {
      if (flight.ids.some((id) => keep.has(id))) return
      cancel()
    }
    const ids = (priority ?? [...keep])
      .filter((id) => state.pendingFrames[id] && !snapshots.has(id) && !hasLocalEdit(id) && !protectedFrames.has(id))
      .slice(0, BATCH_SIZE)
    if (!ids.length) return
    const request = { ids, controller: new AbortController() }
    flight = request
    void load(request)
  }

  async function load(request: Request) {
    const { controller, ids } = request
    const deadline = setTimeout(() => controller.abort(), 15_000)
    try {
      const defs = useStore.getState().canvas?.components ?? empty
      const views = await readWindow(canvasId, ids, defs, renderer, controller.signal)
      if (flight !== request) return
      controller.signal.throwIfAborted()
      const { canvas, pendingFrames: waiting, streams } = useStore.getState()
      if (!canvas || canvas.id !== canvasId) return
      const byId = new Map(views.map((v) => [v.frameId, v]))
      const protectedFrames = protectedIds()
      const pendingFrames = { ...waiting }
      let accepted = false
      const frames = canvas.frames.map((frame) => {
        const { id } = frame
        const view = byId.get(id)
        if (!view || !pendingFrames[id] || protectedFrames.has(id) || hasLocalEdit(id)) return frame
        if (frame.updatedAt !== view.updatedAt || (frame.rendered ?? 0) !== view.rendered) return frame
        if (view.kind === 'fallback') {
          // A restarted server can know about an unfinished actor stream
          // before the room does. Show the snapshot once, keeping the
          // frame pending (read-only) until the next invalidation.
          if (!streams[id] && view.streaming !== true) return frame
          snapshots.add(id)
        } else delete pendingFrames[id]
        accepted = true
        if (view.references) session.references.set(id, view.references)
        else session.references.delete(id)
        return { ...frame, html: sourceOf(view.html, canvas.components ?? empty) }
      })
      if (accepted) {
        misses = 0
        useStore.setState({ canvas: { ...canvas, frames }, pendingFrames })
      } else if (++misses >= 3) failed()
    } catch {
      // The room can still supply ordinary page documents on a fresh join.
      if (flight === request) failed()
    } finally {
      clearTimeout(deadline)
      if (flight === request) {
        flight = undefined
        schedule()
      }
    }
  }

  const session = editorSession()
  const unsubscribe = [
    useFrameSaves.subscribe(schedule),
    session.htmlDrafts.subscribe(schedule),
    session.propertyDrafts.subscribe(schedule),
    onLocalEditSettled(schedule),
    useStore.subscribe((s, prev) => {
      if (
        s.activePageId !== prev.activePageId ||
        s.canvas?.frames !== prev.canvas?.frames ||
        s.selectedIds !== prev.selectedIds ||
        s.pendingFrames !== prev.pendingFrames
      )
        schedule()
    }),
  ]
  schedule()
  return {
    schedule,
    invalidate,
    componentChanged(componentId: string) {
      // An actor can serve a cold frame without retaining it. There may
      // be no later frame event, and no prior HTML to search on first read.
      const ids = new Set(flight?.ids)
      for (const frame of useStore.getState().canvas?.frames ?? []) {
        if (frame.html.includes(componentId)) ids.add(frame.id)
      }
      invalidate([...ids])
    },
    forget(id: string) {
      snapshots.delete(id)
      session.references.delete(id)
    },
    roomFrame(frame: WireFrame, own: boolean) {
      // The receipt carries the full frame. Keep the pre-command version
      // usable for idempotent retry while its room echo is ahead of HTTP.
      const saving = own && session.instanceEdits.get(frame.id)
      if (saving) {
        const reconcile = () => {
          if (!stopped && useStore.getState().canvas?.frames.some((f) => f.id === frame.id))
            this.roomFrame(frame, false)
        }
        void saving.then(reconcile, reconcile)
        return
      }
      const state = useStore.getState()
      const prior = state.canvas?.frames.find((f) => f.id === frame.id)
      if (
        prior &&
        (prior.updatedAt > frame.updatedAt ||
          (prior.updatedAt === frame.updatedAt && (prior.rendered ?? 0) > (frame.rendered ?? 0)))
      )
        return
      if (
        prior &&
        !state.streams[frame.id] &&
        !state.pendingFrames[frame.id] &&
        prior.updatedAt === frame.updatedAt &&
        (prior.rendered ?? 0) === (frame.rendered ?? 0)
      )
        return
      state.upsertFrameMeta(frame)
      invalidate([frame.id])
    },
    stop() {
      stopped = true
      clearTimeout(timer)
      cancel()
      renderer.stop()
      for (const off of unsubscribe) off()
    },
  }
}
