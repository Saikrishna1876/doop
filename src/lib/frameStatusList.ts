import type { FrameStatus } from '../../shared/frameStatuses'

/** Edits to a workspace's frame status list as the settings card makes them.
 *  The list stays grouped by category (parseFrameStatuses' order), so a status
 *  moves only among those of its own category and a new one joins the end of
 *  its category. Each returns a new list, or the same one when nothing moves. */

/** Swap a status with its neighbour in its category, `by` places away. */
export function moveInCategory(list: readonly FrameStatus[], id: string, by: -1 | 1): readonly FrameStatus[] {
  const status = list.find((s) => s.id === id)
  if (!status) return list
  const same = list.filter((s) => s.category === status.category)
  const other = same[same.indexOf(status) + by]
  if (!other) return list
  return list.map((s) => (s === status ? other : s === other ? status : s))
}

/** Add a status after the last one of its category. */
export function addToCategory(list: readonly FrameStatus[], status: FrameStatus): readonly FrameStatus[] {
  const at = list.reduce((last, s, i) => (s.category === status.category ? i + 1 : last), 0)
  return [...list.slice(0, at), status, ...list.slice(at)]
}

export function patchStatus(
  list: readonly FrameStatus[],
  id: string,
  patch: Partial<Omit<FrameStatus, 'id'>>,
): readonly FrameStatus[] {
  return list.map((s) => (s.id === id ? { ...s, ...patch } : s))
}

export function removeStatus(list: readonly FrameStatus[], id: string): readonly FrameStatus[] {
  return list.filter((s) => s.id !== id)
}

/** An id for a status made in the browser; the server only checks its shape. */
export function newStatusId(): string {
  return `s${Math.random().toString(36).slice(2, 10)}`
}
