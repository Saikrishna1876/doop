import { useEffect } from 'react'
import type { Canvas } from '../../shared/types'
import { isDesktopShell } from './shell'

export function useCanvasDocumentTitle(canvas: Pick<Canvas, 'id' | 'name'> | null, canvasId: string) {
  const title = canvas?.id === canvasId ? `${canvas.name} — Doop` : null

  useEffect(() => {
    if (!title || isDesktopShell()) return
    const previous = document.title
    document.title = title
    return () => {
      document.title = previous
    }
  }, [title])
}
