import { editorSession, type EditorSession } from './editorSession'
import { useStore } from './store'

/** Keep ownership of a write with the visit that submitted it. Its caller
 * still gets the original result, including a rejection. */
export function trackSave(pending: Promise<unknown>, session = editorSession()): void {
  if (!session.disposed) session.saves.add(pending)
  const done = () => session.saves.delete(pending)
  void pending.then(done, done)
}

/** A completed save can enqueue more work, for example after loading a page. */
export async function settleSaves(session: EditorSession) {
  while (!session.disposed && session.saves.size) await Promise.allSettled(session.saves)
}

/** One editor command may issue several requests. Reconcile each failed
 * item before undo can run, and report at most one failure for the command.
 * Queues with a confirmed predecessor use track() and reconcile in order. */
export function beginMutation(canvasId = useStore.getState().canvas?.id) {
  const session = editorSession()
  const current = () => !session.disposed && useStore.getState().canvas?.id === canvasId
  function track<T>(pending: Promise<T>) {
    trackSave(pending, session)
    return pending
  }
  let notified = false
  function submit<T>(
    pending: Promise<T>,
    handlers: {
      saved?: (value: T) => void
      rollback?: () => void
      failure: (error: unknown) => string
    },
  ) {
    void track(
      pending.then(
        (value) => {
          if (current()) handlers.saved?.(value)
        },
        (error: unknown) => {
          if (!current()) return
          handlers.rollback?.()
          if (notified) return
          notified = true
          useStore.getState().pushNotice(handlers.failure(error))
        },
      ),
    )
  }
  return { current, track, submit }
}
