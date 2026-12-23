// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import { HeatmapOverlay } from '../src/integrations/posthog/HeatmapOverlay'

vi.mock('@/lib/i18n', () => ({ useT: () => (key: string) => key }))
vi.mock('../src/lib/pages', () => ({
  usePageCanvas: () => ({ frames: [{ id: 'hero', x: 30, y: 20, width: 600, height: 900, rotation: 35 }] }),
}))
vi.mock('../src/integrations/posthog/heatmaps', () => ({
  useHeatmaps: () => ({
    hero: { data: { type: 'click', days: 30, points: [{ x: 5, y: 10, n: 2 }], reach: [{ y: 200, n: 2 }] } },
  }),
}))

it('rotates the clicks and reading markers together around the frame center', () => {
  const root = document.createElement('div')
  root.innerHTML = renderToStaticMarkup(<HeatmapOverlay />)
  const overlay = root.querySelector<HTMLElement>('[data-posthog-heatmap="hero"]')!
  expect(overlay.style.transform).toBe('rotate(35deg)')
  expect(overlay.querySelector('canvas')).not.toBeNull()
  expect(overlay.querySelector('div')?.style.top).toBe('300px')
})
