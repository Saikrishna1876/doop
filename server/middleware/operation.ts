import { store } from '../store.ts'

export function canvasOfPath(path: string): string | undefined {
  const [, kind, id] = /^\/api\/(canvases|frames)\/([^/]+)/.exec(path) ?? []
  if (!id) return undefined
  return kind === 'canvases' ? id : store.getFrame(id)?.canvasId
}
