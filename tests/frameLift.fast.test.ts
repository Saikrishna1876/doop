import { describe, expect, it } from 'vitest'
import { moveFrameMap, replaceReferences, restingMap, wakingMap } from '../shared/frameLift.ts'
import type { FrameMap } from '../shared/frameMap.ts'
import { restingHtml } from '../shared/frameRest.ts'
import { wakingHtml } from '../shared/frameWake.ts'
import { BREAKS, DOCUMENTS, EDITS, defs, insertAt, numbers, positions, prepared } from './editedFrames.ts'

/* What a map may answer is what converting the whole view answers. These hold the two against
   each other over documents of every shape a component takes, and edits of every kind an
   editor, an agent or a broken client makes. */

/** The map says what the two documents are: the same text but for the references. */
function expectTrue(map: FrameMap) {
  let at = 0
  let viewAt = 0
  for (const span of map.spans) {
    expect(map.view.slice(viewAt, span.viewStart)).toBe(map.source.slice(at, span.start))
    expect(map.source.slice(span.start, span.end)).toMatch(/^<doop-use [^]*<\/doop-use>$/)
    at = span.end
    viewAt = span.viewEnd
  }
  expect(map.view.slice(viewAt)).toBe(map.source.slice(at))
}

describe.each(Object.entries(DOCUMENTS))('a map of a frame of %s', (_name, source) => {
  const view = prepared(source)

  it('is the same made from either form', () => {
    const resting = restingMap(view, defs)
    const waking = wakingMap(resting.source, defs, 'frame')
    expect(resting.source).toBe(restingHtml(view, defs))
    expect(waking.view).toBe(view)
    expect(waking.map?.spans).toEqual(resting.map?.spans)
    expect(new Set(waking.map?.defs)).toEqual(new Set(resting.map?.defs))
    expectTrue(resting.map!)
  })

  it.each(Object.entries(EDITS))('follows %s as converting the whole view does', (_edit, change) => {
    for (let seed = 1; seed <= 40; seed++) {
      const pick = numbers(seed)
      let map = restingMap(view, defs).map!
      for (let step = 0; step < 3; step++) {
        const next = prepared(change(map.view, pick), map.view)
        const moved = moveFrameMap(map, next, defs)
        expect(moved?.source, `seed ${seed}, step ${step}`).toBe(restingHtml(next, defs))
        expectTrue(moved!)
        map = moved!
      }
    }
  })

  it.each(BREAKS)('never misreads a view with %j written into it', (text) => {
    const map = restingMap(view, defs).map!
    for (const at of positions(view, /(?<=>)/g).filter((_at, n) => n % 5 === 0)) {
      const next = insertAt(view, at, text)
      const moved = moveFrameMap(map, next, defs)
      if (!moved) continue
      expectTrue(moved)
      expect(wakingHtml(moved.source, defs, 'frame'), `at ${at}`).toBe(
        wakingHtml(restingHtml(next, defs), defs, 'frame'),
      )
    }
  })
})

describe('references replaced in a map', () => {
  const map = restingMap(prepared(DOCUMENTS.cards), defs).map!
  const change = (at: number, from: string, to: string) => {
    const { start, end, viewStart, viewEnd } = map.spans[at]!
    const before = map.source.slice(start, end)
    const after = before.replace(from, to)
    expect(after).not.toBe(before)
    return [
      before,
      { after, shown: map.view.slice(viewStart, viewEnd), shows: wakingHtml(after, defs, 'frame') },
    ] as const
  }

  it('give the map of the frame with them', () => {
    const changes = new Map([change(1, 'Card 1', 'A longer title'), change(3, 'In 3', 'x')])
    const moved = replaceReferences(map, changes, [])!
    expect(moved.view).toBe(wakingHtml(moved.source, defs, 'frame'))
    expect(moved.source).toBe(restingHtml(moved.view, defs))
    expect(moved.source).toBe(map.source.replace('Card 1', 'A longer title').replace('In 3', 'x'))
    expectTrue(moved)
  })

  it('give nothing when one is not in the frame, or shows something else there', () => {
    const [before, first] = change(1, 'Card 1', 'New')
    expect(replaceReferences(map, new Map([[before, { ...first, shown: 'other' }]]), [])).toBeUndefined()
    expect(replaceReferences(map, new Map([['<doop-use></doop-use>', first]]), [])).toBeUndefined()
  })
})

describe('a map', () => {
  const source = prepared(DOCUMENTS.cards)
  const map = () => restingMap(source, defs).map!
  const edited = source.replace('Part 1', 'Part one')

  it('answers nothing once a definition it was rendered from is another', () => {
    const changed = defs.map((def) => (def.name === 'Icon' ? { ...def } : def))
    expect(moveFrameMap(map(), edited, defs)).toBeDefined()
    expect(moveFrameMap(map(), edited, changed)).toBeUndefined()
  })

  it('keeps answering when a definition it does not use changes', () => {
    const changed = defs.map((def) => (def.name === 'Row' ? { ...def } : def))
    expect(moveFrameMap(map(), edited, changed)).toBeDefined()
  })

  it('answers nothing while a definition is not in the database', () => {
    expect(moveFrameMap(map(), edited, defs, { stored: (def) => def.name !== 'Button' })).toBeUndefined()
  })

  it('answers nothing where telling takes reading more than it may', () => {
    const text = '<p>Plain text</p>'.repeat(200)
    const long = prepared(`<main><h1>Title</h1>${text}${DOCUMENTS.cards}${text}</main>`)
    const held = restingMap(long, defs).map!
    const maxParse = text.length
    /* all of the text before the first reference, as it was and as it is */
    expect(moveFrameMap(held, long.replace('Title', 'New'), defs)).toBeDefined()
    expect(moveFrameMap(held, long.replace('Title', 'New'), defs, { maxParse })).toBeUndefined()
    /* what comes after the last one is read as it was, however long it is */
    const ended = long.slice(0, -'</main>'.length) + '<p>End</p></main>'
    expect(moveFrameMap(held, ended, defs, { maxParse: 0 })?.source).toBe(restingHtml(ended, defs))
  })

  it('is not made for a frame with an instance left written out', () => {
    expect(restingMap(source, defs, { stored: (def) => def.name === 'Icon' }).map).toBeUndefined()
    const deleted = defs.map((def) => (def.name === 'Icon' ? { ...def, status: 'deleted' as const } : def))
    expect(restingMap(source, deleted).map).toBeUndefined()
  })

  it('is not made for a frame with a reference that did not render', () => {
    const { source: stored } = restingMap(source, defs)
    expect(wakingMap(stored, [], 'frame', undefined, () => {}).map).toBeUndefined()
  })
})
