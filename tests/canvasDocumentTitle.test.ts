// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { useCanvasDocumentTitle } from '../src/lib/canvasDocumentTitle'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

it('tracks the loaded canvas, and restores the title when navigating away', () => {
  const root = createRoot(document.createElement('div'))
  const original = 'Doop'
  document.title = original
  const canvas = { id: 'one', name: 'Website' }
  type TitleArgs = Parameters<typeof useCanvasDocumentTitle>
  function CanvasTitle({ args }: { args: TitleArgs }) {
    useCanvasDocumentTitle(...args)
    return null
  }
  const render = (...args: TitleArgs) => act(() => root.render(createElement(CanvasTitle, { args })))

  try {
    render(canvas, 'one')
    expect(document.title).toBe('Website — Doop')
    render({ ...canvas, name: 'Site' }, 'one')
    expect(document.title).toBe('Site — Doop')
    render(canvas, 'two')
    expect(document.title).toBe(original)
    render({ id: 'two', name: 'Mobile' }, 'two')
    expect(document.title).toBe('Mobile — Doop')
  } finally {
    act(() => root.unmount())
  }
  expect(document.title).toBe(original)
})
