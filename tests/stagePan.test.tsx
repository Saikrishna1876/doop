// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Stage } from '../src/components/Stage'
import { TooltipProvider } from '../src/components/ui/tooltip'
import { useStore } from '../src/lib/store'
import { useCamera } from '../src/lib/camera'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function canSelectText() {
  return document.body.dispatchEvent(new Event('selectstart', { bubbles: true, cancelable: true }))
}

it('resumes panning with the first finger after the second finger lifts', async () => {
  useStore.getState().setCanvas({ id: 'c', name: 'Test', frames: [], createdAt: 1, updatedAt: 1 })
  useStore.getState().setTool('hand')
  const div = document.createElement('div')
  document.body.appendChild(div)
  const root = createRoot(div)
  try {
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Stage onAddFrame={() => {}} hideTools />
        </TooltipProvider>,
      ),
    )
    const stage = div.querySelector('.stage') as HTMLElement
    stage.setPointerCapture = vi.fn()
    const point = (type: string, id: number, x: number) =>
      act(() => {
        stage.dispatchEvent(
          new PointerEvent(type, {
            pointerId: id,
            pointerType: 'touch',
            isPrimary: id === 1,
            clientX: x,
            clientY: 60,
            button: 0,
            bubbles: true,
          }),
        )
      })
    const initial = useCamera.getState().viewport.x
    point('pointerdown', 1, 10)
    point('pointermove', 1, 50)
    const x = useCamera.getState().viewport.x
    expect(x).toEqual(initial + 40)
    expect(stage.setPointerCapture).toHaveBeenCalledWith(1)
    point('pointerdown', 2, 60)
    const touch = (type: string, xs: number[]) =>
      act(() => {
        const event = new Event(type, { bubbles: true, cancelable: true })
        Object.defineProperty(event, 'touches', { value: xs.map((clientX) => ({ clientX, clientY: 60 })) })
        stage.dispatchEvent(event)
      })
    touch('touchstart', [50, 60])
    point('pointerup', 2, 60)
    touch('touchend', [50])
    expect(canSelectText()).toBe(false)
    point('pointermove', 1, 110)
    const finalX = useCamera.getState().viewport.x
    point('pointerup', 1, 110)
    expect(canSelectText()).toBe(true)
    expect(finalX).toEqual(x + 60)
  } finally {
    act(() => root.unmount())
    div.remove()
  }
})

it('stops panning and releases the window handlers when a pan is interrupted', async () => {
  useStore.getState().setCanvas({ id: 'c', name: 'Test', frames: [], createdAt: 1, updatedAt: 1 })
  useStore.getState().setTool('hand')
  const div = document.createElement('div')
  document.body.appendChild(div)
  const root = createRoot(div)
  try {
    await act(async () =>
      root.render(
        <TooltipProvider>
          <Stage onAddFrame={() => {}} hideTools />
        </TooltipProvider>,
      ),
    )
    const stage = div.querySelector('.stage') as HTMLElement
    stage.setPointerCapture = vi.fn()
    const start = () =>
      act(() => {
        stage.dispatchEvent(new PointerEvent('pointerdown', { pointerId: 1, button: 0, bubbles: true }))
      })
    start()
    expect(canSelectText()).toBe(false)
    expect(stage.classList.contains('cursor-grabbing!')).toBe(true)
    act(() => {
      window.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1 }))
    })
    expect(stage.classList.contains('cursor-grabbing!')).toBe(false)
    expect(canSelectText()).toBe(true)
    const x = useCamera.getState().viewport.x
    window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 30 }))
    expect(useCamera.getState().viewport.x).toEqual(x)
    start()
    act(() => {
      window.dispatchEvent(new Event('blur'))
    })
    expect(canSelectText()).toBe(true)
    start()
  } finally {
    act(() => root.unmount())
    div.remove()
  }
  const x = useCamera.getState().viewport.x
  expect(canSelectText()).toBe(true)
  window.dispatchEvent(new PointerEvent('pointermove', { pointerId: 1, clientX: 30 }))
  expect(useCamera.getState().viewport.x).toEqual(x)
})
