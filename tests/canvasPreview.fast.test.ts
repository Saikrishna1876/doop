import { expect, it } from 'vitest'
import { isCanvasElementHtml, previewFrameOf } from '../shared/canvasPreview'
import type { Canvas, Frame } from '../shared/types'

const STANDALONE = '<html><body data-doop-canvas-element="rect"><svg></svg></body></html>'

function frame(id: string, fields: Partial<Frame> = {}): Frame {
  return {
    id,
    canvasId: 'c',
    pageId: 'p1',
    name: id,
    x: 0,
    y: 0,
    width: 100,
    height: 100,
    html: '<p>frame</p>',
    createdAt: 1,
    updatedAt: 1,
    updatedBy: 'test',
    ...fields,
  }
}

function canvas(frames: Frame[], fields: Partial<Canvas> = {}): Canvas {
  return {
    id: 'c',
    name: 'Canvas',
    createdAt: 1,
    updatedAt: 1,
    pages: [
      { id: 'p1', name: 'Page 1' },
      { id: 'p2', name: 'Page 2' },
    ],
    frames,
    ...fields,
  }
}

const preview = (c: Canvas) => previewFrameOf(c, (f) => isCanvasElementHtml(f.html))

it('tells a standalone shape by its body tag alone', () => {
  expect(isCanvasElementHtml(STANDALONE)).toBe(true)
  expect(isCanvasElementHtml(STANDALONE.replace('<body', '<BODY class="a"'))).toBe(true)
  expect(isCanvasElementHtml('<body><p data-doop-canvas-element="rect"></p></body>')).toBe(false)
  expect(isCanvasElementHtml('<p data-doop-canvas-element="rect"></p>')).toBe(false)
  expect(isCanvasElementHtml('<body')).toBe(false)
})

it('previews the first frame of the first page, in reading order', () => {
  const c = canvas([
    frame('right', { x: 500 }),
    frame('below', { y: 400 }),
    frame('left', { x: 0, y: 10 }),
    frame('other-page', { pageId: 'p2', x: -900, y: -900 }),
  ])
  expect(preview(c)).toBe('left')
})

it('passes over hidden frames and standalone shapes', () => {
  const c = canvas([frame('shape', { html: STANDALONE }), frame('hidden', { hidden: true }), frame('kept', { x: 900 })])
  expect(preview(c)).toBe('kept')
})

it('goes to a later page when the first has nothing to show', () => {
  const c = canvas([frame('shape', { html: STANDALONE }), frame('second', { pageId: 'p2' })])
  expect(preview(c)).toBe('second')
})

it('shows a seeded demo frame only when the canvas has nothing else', () => {
  expect(preview(canvas([frame('welcome', { demo: true })]))).toBe('welcome')
  expect(preview(canvas([frame('welcome', { demo: true }), frame('mine', { x: 900 })]))).toBe('mine')
})

it('previews the picked thumbnail while that frame is there, hidden or not', () => {
  const frames = [frame('first'), frame('picked', { x: 900, hidden: true })]
  expect(preview(canvas(frames, { thumbnailFrameId: 'picked' }))).toBe('picked')
  expect(preview(canvas([frame('first')], { thumbnailFrameId: 'gone' }))).toBe('first')
})

it('previews nothing on a canvas without frames', () => {
  expect(preview(canvas([]))).toBeUndefined()
})

it('prefers a screen to banners, tiny annotations and tall strips on the same page', () => {
  const frames = [
    frame('banner', { width: 4520, height: 120 }),
    frame('note', { y: 200 }),
    frame('strip', { y: 400, width: 300, height: 2400 }),
    frame('screen', { y: 3000, width: 390, height: 844 }),
    frame('desktop', { y: 4000, width: 1440, height: 900 }),
  ]
  expect(preview(canvas(frames))).toBe('screen')
  expect(preview(canvas(frames, { thumbnailFrameId: 'banner' }))).toBe('banner')
  expect(preview(canvas(frames.slice(0, 3)))).toBe('banner')
})
