import { describe, expect, it } from 'vitest'
import { compactSave, editedHtml, htmlEdit, packSpans, savedDocument, unpackSpans } from '../shared/compactSave.ts'
import type { MappedText } from '../shared/frameMap.ts'
import { restingMap, wakingMap } from '../shared/frameLift.ts'
import { BREAKS, DOCUMENTS, EDITS, define, defs, insertAt, numbers, positions, prepared } from './editedFrames.ts'

describe.each(Object.entries(DOCUMENTS))('a compact save of a frame of %s', (_name, source) => {
  const view = prepared(source)
  const map = restingMap(view, defs).map!
  /* what a browser holds of it, by way of the wire */
  const held: MappedText = { source: map.source, view, spans: unpackSpans(packSpans(map.spans)) }

  it.each(Object.entries(EDITS))('stands for the document the browser holds after %s', (_edit, change) => {
    let compact = 0
    for (let seed = 1; seed <= 40; seed++) {
      const html = change(view, numbers(seed))
      const save = compactSave(held, html)
      if (!save) continue
      expect(savedDocument(map, save) ?? html, `seed ${seed}`).toBe(html)
      if (savedDocument(map, save) !== undefined) compact++
    }
    expect(compact).toBeGreaterThan(20)
  })

  it.each(BREAKS)('never stands for another document with %j written into it', (text) => {
    let checked = 0
    for (const at of positions(view, /(?<=>)/g).filter((_at, n) => n % 5 === 0)) {
      const html = insertAt(view, at, text)
      const save = compactSave(held, html)
      if (!save) continue
      expect(savedDocument(map, save) ?? html).toBe(html)
      checked++
    }
    expect(checked).toBeGreaterThan(0)
  })

  it('is refused for a frame whose instances are others by now', () => {
    const save = compactSave(held, view.replace('<body', '<body class="wide"'))!
    const [first] = map.spans
    const other = map.source.slice(first!.start, first!.end)
    const moved = view.slice(0, first!.viewStart) + view.slice(first!.viewEnd)
    expect(savedDocument(map, save)).toBeDefined()
    expect(save.html).toContain(other)
    expect(savedDocument(restingMap(moved, defs).map!, save)).toBeUndefined()
  })
})

it('is refused once a component it shows renders something else of the same length', () => {
  const tag = (text: string) => define('ctag000001', 'Tag', `<b class="tag">${text}</b>`)
  tag('Buy')
  const html = '<doop-use component="Tag"></doop-use>'.repeat(3)
  const held = restingMap(
    prepared(`<!doctype html><html><head></head><body><p>one</p>${html}</body></html>`),
    defs,
  ).map!
  const save = compactSave(held, held.view.replace('one', 'two'))!
  expect(savedDocument(held, save)).toBe(held.view.replace('one', 'two'))

  tag('Pay')
  const now = wakingMap(held.source, defs, 'frame').map!
  expect(now.view).toBe(held.view.replaceAll('Buy', 'Pay'))
  expect(savedDocument(now, save)).toBeUndefined()
})

it('answers with the one replacement that makes the document what was stored', () => {
  for (const [before, after] of [
    ['<p>a</p>', '<p>a</p>'],
    ['<p>a</p>', '<p id="x">a</p>'],
    ['aaaa', 'aa'],
    ['aa', 'aaaa'],
    ['', 'new'],
    ['old', ''],
    ['abcabc', 'abcXabc'],
  ] as const)
    expect(editedHtml(before, htmlEdit(before, after))).toBe(after)
  expect(htmlEdit('<p>same</p>', '<p>same</p>').text).toBe('')
})
