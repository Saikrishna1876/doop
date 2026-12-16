import { editorSession } from './editorSession'
import type { Frame } from '../../shared/types'

/* The newest version of each frame that someone else saved (a teammate, an
   agent, another tab), as the room reported it. Undo and redo of a guarded
   step read it to tell another person's save from this browser's own. */
type SavedFrame = Pick<Frame, 'id' | 'updatedAt' | 'hidden' | 'locked'>
export type Flags = Pick<SavedFrame, 'updatedAt' | 'hidden' | 'locked'>

export function noteTheirSave({ id, updatedAt, hidden, locked }: SavedFrame) {
  const { theirSaves: theirs, flagWatchers: watching } = editorSession()
  if ((theirs.get(id) ?? -Infinity) < updatedAt) theirs.set(id, updatedAt)
  const observers = watching.get(id)
  if (observers) {
    for (const saves of observers) saves.push({ updatedAt, hidden, locked })
  }
}

export function savedByOthersSince(frameId: string, version: number): boolean {
  return (editorSession().theirSaves.get(frameId) ?? -Infinity) > version
}

/** Keep flag values only while a toggle is pending. A room update can arrive
 *  ahead of an earlier HTTP response, so compare server versions. */
export function watchFrameFlags(frameId: string) {
  const watching = editorSession().flagWatchers
  const saves: Flags[] = []
  const observers = watching.get(frameId) ?? new Set<Flags[]>()
  observers.add(saves)
  watching.set(frameId, observers)
  return {
    between(after: number, before: number) {
      let latest: Flags | undefined
      for (const save of saves) {
        if (save.updatedAt > (latest?.updatedAt ?? after) && save.updatedAt < before) latest = save
      }
      return latest
    },
    stop() {
      observers.delete(saves)
      if (!observers.size) watching.delete(frameId)
    },
  }
}
