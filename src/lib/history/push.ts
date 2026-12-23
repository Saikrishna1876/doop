import { editorSession } from '../editorSession'
import type { Entry } from './entries'

const MAX = 100

export function push(entry: Entry) {
  const { undo, redo } = editorSession().history
  undo.push(entry)
  if (undo.length > MAX) undo.shift()
  redo.length = 0
}
