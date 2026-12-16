import type { CSSProperties } from 'react'
import { screenPx } from '../lib/layoutZoom'

/** A hairline on every design-px boundary, `width` px thick in the layer's
 *  own units; the tile size is the caller's. */
export function pixelGridLines(width: number | string): CSSProperties {
  const length = typeof width === 'number' ? `${width}px` : width
  const line = `rgb(128 128 128 / 0.16) ${length}, transparent ${length}`
  return { backgroundImage: `linear-gradient(to right, ${line}), linear-gradient(to bottom, ${line})` }
}

/** A frame's pixel grid: over its document, under everything drawn on the
 *  frame (pins, threads, grips), so the grid never covers the canvas's own UI.
 *  The world's transform already scales the 1px tile with the camera.
 *  Only the line width needs to stay constant on screen. */
export function PixelGrid() {
  return (
    <div
      data-pixel-grid="frame"
      className="pointer-events-none absolute inset-0"
      style={{
        ...pixelGridLines(screenPx(1)),
        backgroundSize: '1px 1px',
        opacity: 'var(--pixel-grid, 0)',
      }}
    />
  )
}
