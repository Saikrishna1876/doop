import { elementIdSelector } from '../../../shared/elementId'
import type { StackWrite } from '../../../shared/frameStack'
import { canvasPages } from '../../../shared/pages'
import type { Frame } from '../../../shared/types'
import { api } from '../api'
import { editorSession } from '../editorSession'
import { requestFrame } from '../frameBridge'
import { clearElementId, elementIdAt, elementName, setElementName } from '../layers'
import { useStore } from '../store'
import { loadFramePages } from '../ws'
import { isConflict, type Command, type Direction, type Entry, type Patch, type Snapshot } from './entries'

/** A name is metadata, not an HTML snapshot. Undo and rollback must update
 *  the live attribute even while the frame is being text-edited.
 *  `stamp` is the `data-doop-id` the first rename gives the element it
 *  reaches by position; undo and redo pass the id's own selector and no
 *  stamp, so a layer whose id is gone is refused, never a neighbour renamed. */
export async function saveLayerName(frameId: string, selector: string, name: string | null, stamp?: string) {
  const store = useStore.getState()
  const frame = store.canvas?.frames.find((f) => f.id === frameId)
  if (!frame) throw new Error('Frame removed')
  const before = elementName(frame.html, selector)
  const stamping = !!stamp && elementIdAt(frame.html, selector) === null
  const html = setElementName(frame.html, selector, name, stamp)
  if (html === null) throw new Error('Layer removed')
  const session = editorSession()
  store.patchFrameLocal(frameId, { html })
  const mirrored = requestFrame(frameId, 'doop:rename', { selector, name, ...(stamping ? { elementId: stamp } : {}) })
  try {
    await api.updateFrame(frameId, { html })
    await mirrored
  } catch (err) {
    const s = useStore.getState()
    const current = s.canvas?.frames.find((f) => f.id === frameId)
    if (
      s.canvas?.id === frame.canvasId &&
      !session.disposed &&
      current &&
      elementName(current.html, selector) === name
    ) {
      /* a stamp this write made goes with it, in the saved and the live document */
      const named = setElementName(current.html, selector, before)
      const rollback = named !== null && stamping ? clearElementId(named, selector) : named
      if (rollback !== null) {
        s.patchFrameLocal(frameId, { html: rollback })
        await requestFrame(frameId, 'doop:rename', { selector, name: before, ...(stamping ? { elementId: null } : {}) })
      }
    }
    throw err
  }
}

/** Write a stacking order: locally at once, then to the server as one
 *  request; a refusal puts every frame back, so the order is never half
 *  changed. Rejects with the server's error after rolling back. */
export async function saveStack(canvasId: string, before: StackWrite[], after: StackWrite[]) {
  const session = editorSession()
  const set = (writes: StackWrite[]) => {
    const s = useStore.getState()
    if (session.disposed || s.canvas?.id !== canvasId) return
    for (const { id, z } of writes) s.patchFrameLocal(id, { z })
  }
  set(after)
  try {
    await api.restackFrames(canvasId, after)
  } catch (err) {
    set(before)
    throw err
  }
}

/* undoing a delete recreates the frame under a fresh server id — every
   other entry that pointed at the old id must follow it */
function remapId(oldId: string, newId: string) {
  const visit = (e: Entry) => {
    if (e.type === 'group' || e.type === 'transfer') e.entries.forEach(visit)
    else if (e.type === 'stack') {
      for (const w of [...e.before, ...e.after]) if (w.id === oldId) w.id = newId
    } else if (e.type !== 'pages' && e.type !== 'guide' && e.type !== 'page-background' && e.frameId === oldId)
      e.frameId = newId
  }
  const { undo, redo } = editorSession().history
  for (const e of [...undo, ...redo]) visit(e)
}

async function recreate(e: { frameId: string; snapshot: Snapshot; version?: number }) {
  const session = editorSession()
  const { canvasId, ...rest } = e.snapshot
  const canvas = useStore.getState().canvas
  if (!canvas || canvas.id !== canvasId) throw new Error('ClientCanvas changed')
  const pages = canvasPages(canvas)
  if (!rest.pageId || !pages.some((p) => p.id === rest.pageId)) rest.pageId = pages[0]!.id
  const f = await api.createFrame(canvasId, rest)
  if (session.disposed) return
  useStore.getState().upsertFrame(f)
  remapId(e.frameId, f.id)
  e.frameId = f.id
  e.version = f.updatedAt
}

/* The version a guarded write expects the server to hold: the newest this
   browser knows of, its own saves included, so a save by someone else that
   lands meanwhile makes the write a conflict rather than overwrite it. */
function expectedVersion(e: { frameId: string; version?: number }, guarded: boolean): number | undefined {
  if (!guarded || e.version === undefined) return undefined
  const frame = useStore.getState().canvas?.frames.find((f) => f.id === e.frameId)
  return Math.max(e.version, frame?.updatedAt ?? 0)
}

export async function applyStack(e: Command<'stack'>, direction: Direction) {
  const forward = direction === 'redo'
  if (useStore.getState().canvas?.id !== e.canvasId) throw new Error('ClientCanvas changed')
  await saveStack(e.canvasId, forward ? e.before : e.after, forward ? e.after : e.before)
}

export async function applyLayerName(e: Command<'layer-name'>, direction: Direction) {
  const session = editorSession()
  const forward = direction === 'redo'
  /* the name is written into the frame's HTML: its page is read first if this browser has not */
  await loadFramePages([e.frameId])
  if (session.disposed) return null
  await saveLayerName(
    e.frameId,
    e.elementId ? elementIdSelector(e.elementId) : e.selector,
    forward ? e.after : e.before,
  )
  return e
}

export async function applyUpdate(e: Command<'update'>, direction: Direction, guarded: boolean) {
  const session = editorSession()
  const forward = direction === 'redo'
  const patch = { ...(forward ? e.after : e.before) }
  /* an HTML step on a frame whose page this browser has not read: read it
       first, so the save is not refused and the page shows the result */
  if ('html' in patch) await loadFramePages([e.frameId])
  if (session.disposed) return null
  /* a frame that was straight has no rotation to go back to: JSON drops
       an undefined field, so the server is told 0 to clear the turn */
  if ('rotation' in patch && patch.rotation === undefined) patch.rotation = 0
  const canvas = useStore.getState().canvas
  if (patch.pageId !== undefined && canvas) {
    const pages = canvasPages(canvas)
    if (!pages.some((page) => page.id === patch.pageId)) patch.pageId = pages[0]!.id
  }
  const frame = canvas?.frames.find((frame) => frame.id === e.frameId)
  const rollback = frame
    ? (Object.fromEntries(Object.keys(patch).map((key) => [key, frame[key as keyof Frame]])) as Patch)
    : forward
      ? e.before
      : e.after
  useStore.getState().patchFrameLocal(e.frameId, patch)
  try {
    /* a save that answers with no frame leaves the step unguarded */
    const expected = expectedVersion(e, guarded)
    const saved: Frame | undefined = await (expected === undefined
      ? api.updateFrame(e.frameId, patch)
      : api.updateFrame(e.frameId, patch, expected))
    e.version = saved?.updatedAt
    // Remember the actual fallback so the opposite operation stays reversible.
    if (forward) e.after = patch
    else e.before = patch
  } catch (err) {
    if (session.disposed) return null
    /* the server kept the old value — put the local copy back in step
         with it rather than leave a client-only position behind. A
         conflict brings the server's frame; a newer one already here (the
         save that caused it) stays as it is. */
    const s = useStore.getState()
    const remote = isConflict(err) ? ((err as { body?: { frame?: Frame } }).body?.frame ?? null) : null
    const current = s.canvas?.frames.find((f) => f.id === e.frameId)
    const newer = (than: Frame | undefined) => !!current && !!than && current.updatedAt > than.updatedAt
    if (remote?.id === e.frameId) {
      if (!newer(remote)) s.upsertFrame(remote)
    } else if (!newer(frame)) s.patchFrameLocal(e.frameId, rollback)
    throw err
  }
  return e
}

export async function applyExistence(e: Command<'create' | 'delete'>, direction: Direction, guarded: boolean) {
  const session = editorSession()
  if ((e.type === 'create') === (direction === 'redo')) {
    await recreate(e)
  } else {
    const expected = expectedVersion(e, guarded)
    await (expected === undefined ? api.deleteFrame(e.frameId) : api.deleteFrame(e.frameId, expected))
    if (!session.disposed) useStore.getState().removeFrame(e.frameId)
  }
  return e
}
