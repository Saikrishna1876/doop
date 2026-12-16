import { createStore } from 'zustand/vanilla'
import type { HistoryEntry } from './history'
import type { FlagQueue } from './frameMutations'
import type { Flags } from './theirSaves'

type HtmlDraft = { html: string; state: 'dirty' } | { state: 'saved' }

/** One visit to a canvas. Already submitted writes may finish after navigation,
 *  but they cannot publish into a later visit, even to the same canvas. */
function createSession(canvasId?: string) {
  return {
    canvasId,
    disposed: false,
    history: { undo: [] as HistoryEntry[], redo: [] as HistoryEntry[], busy: false },
    saves: new Set<Promise<unknown>>(),
    htmlDrafts: createStore<Record<string, HtmlDraft>>(() => ({})),
    flags: new Map<string, FlagQueue>(),
    theirSaves: new Map<string, number>(),
    flagWatchers: new Map<string, Set<Flags[]>>(),
    dispose() {
      if (this.disposed) return
      this.disposed = true
      this.history.undo.length = this.history.redo.length = 0
      this.saves.clear()
      this.htmlDrafts.setState({}, true)
      this.flags.clear()
      this.theirSaves.clear()
      for (const observers of this.flagWatchers.values()) {
        for (const saves of observers) saves.length = 0
        observers.clear()
      }
      this.flagWatchers.clear()
      if (current === this) current = undefined
    },
  }
}

export type EditorSession = ReturnType<typeof createSession>
let current: EditorSession | undefined

/** Standalone editors and test fixtures can also use history without CanvasPage. */
export function editorSession(): EditorSession {
  return (current ??= createSession())
}

export function openEditorSession(canvasId: string): EditorSession {
  current?.dispose()
  current = createSession(canvasId)
  return current
}
