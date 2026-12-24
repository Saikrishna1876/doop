// @vitest-environment happy-dom
import { act, createRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useCanvasLayout } from '../src/hooks/use-mobile'
import { ZoomControls } from '../src/components/ZoomControls'
import { Onboarding } from '../src/components/Onboarding'
import { useCamera } from '../src/lib/camera'
import { useStore } from '../src/lib/store'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

interface MediaState {
  width: number
  coarse: boolean
}

function installMatchMedia(initial: MediaState) {
  let state = { ...initial }
  const lists = new Map<string, { matches: boolean; listeners: Set<(e: MediaQueryListEvent) => void> }>()

  /* a list matches when one of its queries does, and a query when all its conditions do */
  const evaluate = (query: string): boolean =>
    query.split(', ').some((one) =>
      one.split(' and ').every((condition) => {
        if (condition === '(pointer: coarse)') return state.coarse
        const below = condition.match(/^\(width < ([\d.]+)rem\)$/)
        return !!below && state.width < Number(below[1]) * 16
      }),
    )

  const original = window.matchMedia
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: (query: string) => {
      let entry = lists.get(query)
      if (!entry) {
        entry = { matches: evaluate(query), listeners: new Set() }
        lists.set(query, entry)
      } else {
        entry.matches = evaluate(query)
      }
      return {
        media: query,
        get matches() {
          return evaluate(query)
        },
        addEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => entry.listeners.add(cb),
        removeEventListener: (_type: string, cb: (e: MediaQueryListEvent) => void) => entry.listeners.delete(cb),
      } as unknown as MediaQueryList
    },
  })

  return {
    update(next: MediaState) {
      state = { ...next }
      for (const [query, entry] of lists) {
        const matches = evaluate(query)
        if (matches === entry.matches) continue
        entry.matches = matches
        const event = { matches, media: query } as MediaQueryListEvent
        for (const cb of entry.listeners) cb(event)
      }
    },
    restore() {
      Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: original })
    },
  }
}

let host: HTMLDivElement
let root: Root
let media: ReturnType<typeof installMatchMedia>

beforeEach(() => {
  localStorage.clear()
  useCamera.setState({ viewport: { x: 0, y: 0, zoom: 1 } })
  media = installMatchMedia({ width: 1200, coarse: false })
  host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
})

afterEach(async () => {
  await act(async () => root.unmount())
  host.remove()
  media.restore()
  localStorage.clear()
})

function LayoutProbe() {
  return <div data-layout={useCanvasLayout()} />
}

describe('useCanvasLayout', () => {
  it('follows the window and the pointer as they change', async () => {
    await act(async () => root.render(<LayoutProbe />))
    const layout = () => host.querySelector<HTMLElement>('[data-layout]')!.dataset.layout
    expect(layout()).toBe('wide')

    const steps = [
      { width: 900, coarse: false, expected: 'narrow' },
      { width: 900, coarse: true, expected: 'phone' },
      { width: 901, coarse: true, expected: 'wide' },
      { width: 639, coarse: false, expected: 'phone' },
      { width: 640, coarse: false, expected: 'narrow' },
    ]
    for (const { expected, ...state } of steps) {
      await act(async () => media.update(state))
      expect(layout(), `${state.width}px, ${state.coarse ? 'touch' : 'mouse'}`).toBe(expected)
    }
  })
})

describe('side panels', () => {
  const open = () => {
    const { layersOpen, agentsOpen } = useStore.getState()
    return { layersOpen, agentsOpen }
  }
  const bothOpen = () => useStore.setState({ layersOpen: true, agentsOpen: true })

  it('closes Layers and Agents for each other and for the properties in a narrow window', () => {
    media.update({ width: 760, coarse: false })
    const s = useStore.getState()
    s.setAgentsOpen(true)
    expect(open()).toEqual({ layersOpen: false, agentsOpen: true })
    s.setLayersOpen(true)
    expect(open()).toEqual({ layersOpen: true, agentsOpen: false })

    for (const openProperties of [
      () => s.openInspector(),
      () => s.openElementPanel(),
      () => s.showInspector(),
      () => s.setPagePanelOpen(true),
      () => s.setTool('frame'),
    ]) {
      bothOpen()
      openProperties()
      expect(open(), String(openProperties)).toEqual({ layersOpen: false, agentsOpen: false })
    }
  })

  it('makes room for Find in a narrow window, and ends it when another panel takes the place of Layers', () => {
    media.update({ width: 760, coarse: false })
    const s = useStore.getState()
    s.setLayersOpen(false)
    s.setAgentsOpen(true)
    s.openFind('find')
    expect(open()).toEqual({ layersOpen: true, agentsOpen: false })
    s.setAgentsOpen(true)
    expect(open()).toEqual({ layersOpen: false, agentsOpen: true })
    expect(useStore.getState().find).toBeNull()
  })

  it('leaves the open ones alone when a panel closes or another tool is picked', () => {
    media.update({ width: 760, coarse: false })
    const s = useStore.getState()
    bothOpen()
    s.setPagePanelOpen(false)
    s.setTool('hand')
    expect(open()).toEqual({ layersOpen: true, agentsOpen: true })
  })

  it.each([
    { width: 1200, coarse: false },
    { width: 901, coarse: true },
    { width: 760, coarse: true },
  ])('keeps the others open at $width px (touch: $coarse)', (state) => {
    media.update(state)
    const s = useStore.getState()
    s.setLayersOpen(true)
    s.setAgentsOpen(true)
    s.openInspector()
    expect(open()).toEqual({ layersOpen: true, agentsOpen: true })
  })
})

describe('canvas controls in narrow desktop vs phone', () => {
  it('keeps ZoomControls docked bottom-right with desktop menu items in narrow desktop, and centers it on phone', async () => {
    media.update({ width: 760, coarse: false })
    await act(async () =>
      root.render(
        <ZoomControls
          labelRef={createRef<HTMLSpanElement>()}
          hidden={false}
          onZoomIn={vi.fn()}
          onZoomOut={vi.fn()}
          onZoomTo={vi.fn()}
          onFit={vi.fn()}
          onFitSelection={vi.fn()}
        />,
      ),
    )

    const bar = () => host.querySelector<HTMLElement>('[data-slot="toolbar"]')!
    expect(bar().className).toContain('right-[var(--chrome-right,12px)]')
    expect(bar().className).not.toContain('left-1/2')

    const trigger = host.querySelector<HTMLButtonElement>('button[aria-label="Zoom level"]')!
    await act(async () => {
      trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }))
    })
    const items = [...document.querySelectorAll('[role="menuitem"]')].map((el) => el.textContent ?? '')
    expect(items.some((text) => text.startsWith('Show rulers'))).toBe(true)

    await act(async () => media.update({ width: 760, coarse: true }))
    expect(bar().className).toContain('left-1/2')
    expect(bar().className).not.toContain('right-[var(--chrome-right,12px)]')
  })

  it('keeps Onboarding as a desktop card in narrow desktop and collapses to a trigger on phone', async () => {
    media.update({ width: 760, coarse: false })
    await act(async () => root.render(<Onboarding canvasId="c1" />))
    expect(host.querySelector('aside[aria-label="Getting started"]')).not.toBeNull()

    await act(async () => media.update({ width: 500, coarse: false }))
    expect(host.querySelector('aside[aria-label="Getting started"]')).toBeNull()
    expect(host.querySelector('button')?.textContent).toContain('Getting started')
  })
})
