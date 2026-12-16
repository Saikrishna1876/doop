import { describe, expect, it } from 'vitest'
import { findInPages } from '../src/lib/pageFind'
import type { Frame } from '../shared/types'

function frame(id: string, name: string, pageId: string | undefined, x = 0, y = 0): Frame {
  return { id, name, pageId, x, y, width: 100, height: 100, html: '' } as Frame
}

const canvas = {
  id: 'c1',
  pages: [
    { id: 'p1', name: 'Onboarding' },
    { id: 'p2', name: 'Checkout' },
    { id: 'p3', name: 'Settings' },
  ],
  frames: [
    frame('a', 'Sign in', 'p1'),
    frame('b', 'Checkout — cart', 'p2', 400),
    frame('c', 'Checkout — payment', 'p2', 0),
    frame('d', 'Profile', 'p3'),
  ],
}

describe('findInPages', () => {
  it('finds nothing for an empty or blank query', () => {
    expect(findInPages(canvas, '')).toEqual([])
    expect(findInPages(canvas, '   ')).toEqual([])
  })

  it('groups frames under their page, in page order and reading order, ignoring case', () => {
    const groups = findInPages(canvas, 'CHECKOUT')
    expect(groups.map((g) => g.page.id)).toEqual(['p2'])
    expect(groups[0]!.match).toEqual({ start: 0, end: 8 })
    expect(groups[0]!.frames.map((f) => f.frame.id)).toEqual(['c', 'b'])
  })

  it('lists a page whose name matches even when none of its frames do', () => {
    const groups = findInPages(canvas, 'sett')
    expect(groups).toEqual([{ page: canvas.pages[2], match: { start: 0, end: 4 }, frames: [] }])
  })

  it('lists a page by its frames alone, with the match marked in the frame name', () => {
    const groups = findInPages(canvas, 'in')
    expect(groups.map((g) => [g.page.id, g.match, g.frames.map((f) => f.frame.id)])).toEqual([
      ['p1', { start: 7, end: 9 }, ['a']],
      ['p3', { start: 4, end: 6 }, []],
    ])
    expect(groups[0]!.frames[0]!.match).toEqual({ start: 5, end: 7 })
  })

  it('puts a frame without a page on the first page', () => {
    const groups = findInPages({ ...canvas, frames: [frame('e', 'Loose', undefined)] }, 'loose')
    expect(groups.map((g) => g.page.id)).toEqual(['p1'])
  })

  it('marks the name’s own letters when lowercasing would change its length', () => {
    const groups = findInPages({ ...canvas, frames: [frame('i', 'İdea board', 'p1')] }, 'dea')
    expect(groups[0]!.frames[0]!.match).toEqual({ start: 1, end: 4 })
  })

  it('takes the query literally, not as a pattern', () => {
    expect(findInPages({ ...canvas, frames: [frame('r', 'Cart (v2)', 'p2')] }, '(v2').map((g) => g.page.id)).toEqual([
      'p2',
    ])
    expect(findInPages(canvas, '.*')).toEqual([])
  })
})
