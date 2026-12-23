import type { Frame } from '../../shared/types'
import { beginMutation } from './editorMutation'
import { editorSession } from './editorSession'
import { beginFrameSave } from './frameSaves'
import { useStore } from './store'

/** Inspector edits of either kind share one queue per visit and frame. */
export function queueInstanceEdit(
  frame: Pick<Frame, 'id' | 'canvasId'>,
  run: (current: () => Frame | undefined) => Promise<void>,
) {
  const session = editorSession()
  const mutation = beginMutation(frame.canvasId)
  const { instanceEdits } = session
  const previous = instanceEdits.get(frame.id)
  const finish = beginFrameSave(frame.id)
  const pending = save().finally(() => {
    if (instanceEdits.get(frame.id) === pending) instanceEdits.delete(frame.id)
    finish()
  })
  instanceEdits.set(frame.id, pending)
  return mutation.track(pending)

  function current() {
    if (mutation.current()) return useStore.getState().canvas?.frames.find((f) => f.id === frame.id)
  }
  async function save() {
    // A failed undo reports to its own caller. Later commands recheck the current frame.
    if (previous) await previous.catch(() => {})
    if (mutation.current()) await run(current)
  }
}
