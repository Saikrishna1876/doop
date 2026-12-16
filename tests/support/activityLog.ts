import type { ActivityItem } from '../../shared/types.ts'

/* The server keeps no activity lines in memory: each is stored and sent to the room. A test
   whose persistence is mocked hands `saveActivity` to this, and reads a canvas's lines back. */

const saved: { canvasId: string; item: ActivityItem }[] = []

export function saveActivity(canvasId: string, item: ActivityItem) {
  saved.push({ canvasId, item })
}

/** A canvas's activity lines as stored, newest first (as the Activity tab reads them). */
export function activityOf(canvasId: string): ActivityItem[] {
  return saved
    .filter((entry) => entry.canvasId === canvasId)
    .map((entry) => entry.item)
    .reverse()
}
