// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { CanvasViews } from '../src/lib/canvasViews'
import { editorOpeningSearch, editorSession, openEditorSession } from '../src/lib/editorSession'
import { openingPageId } from '../src/lib/pageLink'

const size = { width: 1200, height: 800 }
const camera = { x: -920, y: 330, zoom: 1.75 }

afterEach(() => {
  vi.restoreAllMocks()
  editorSession().dispose()
  localStorage.clear()
})

it('remembers each page separately, scoped to the canvas and account, with the same centre when resized', () => {
  const views = new CanvasViews('c', 'alice')
  views.save('first', camera, size)
  views.save('second', { ...camera, zoom: 0.25 }, size)
  const reopened = new CanvasViews('c', 'alice')
  expect(reopened.lastPageId).toBe('second')
  expect(reopened.get('second', size)).toEqual({ ...camera, zoom: 0.25 })
  expect(reopened.get('first', { width: 1000, height: 880 })).toEqual({ x: -1020, y: 370, zoom: 1.75 })
  expect(new CanvasViews('other', 'alice').lastPageId).toBeUndefined()
  expect(new CanvasViews('c', 'bob').lastPageId).toBeUndefined()
  expect(new CanvasViews('c').lastPageId).toBeUndefined()
})

it('keeps links authoritative and falls back to the library landing page if the saved page is gone', () => {
  openEditorSession('c', 'alice').views.save('second', camera, size)
  expect(editorOpeningSearch('c', '?connect=1')).toBe('?connect=1&page=second')
  for (const link of ['?page=first', '?frame=f', '?frame=f&element=e', '?comment=thread']) {
    expect(editorOpeningSearch('c', link)).toBe(link)
  }
  const canvas = {
    id: 'c',
    pages: [
      { id: 'first', name: 'First' },
      { id: 'parts', name: 'Components' },
    ],
    frames: [],
    landingPageId: 'parts',
  }
  expect(openingPageId(canvas, editorOpeningSearch('c', ''))).toBe('parts')
  expect(editorOpeningSearch('other', '')).toBe('')
  editorSession().dispose()
  expect(editorOpeningSearch('c', '')).toBe('')
})

it('ignores invalid saved cameras and still switches pages when storage is blocked', () => {
  new CanvasViews('c', 'alice').save('first', camera, size)
  const key = localStorage.key(0)!
  localStorage.setItem(key, JSON.stringify([null, { pageId: 'second', ...camera, ...size, zoom: 0 }]))
  expect(new CanvasViews('c', 'alice').lastPageId).toBeUndefined()
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked')
  })
  const views = new CanvasViews('c', 'alice')
  views.save('second', camera, size)
  expect(views.get('second', size)).toEqual(camera)
})
