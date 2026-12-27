// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { findInRuns, replaceInHtml, textRuns, type FindOptions } from '../src/lib/actions/findText'

const doc = (body: string) =>
  `<!doctype html><html><head><title>Plan</title><style>.plan{}</style></head><body>${body}</body></html>`
const findInHtml = (html: string, query: string, options?: FindOptions) => findInRuns(textRuns(html), query, options)
const bodyOf = (html: string) => new DOMParser().parseFromString(html, 'text/html').body.innerHTML

describe('findInRuns', () => {
  const html = doc('<h1>Pricing plan</h1><p>Pick a <b>Plan</b> today.</p><script>var plan = 1</script>')

  it('finds text a person reads, never scripts, styles or the title', () => {
    expect(findInHtml(html, 'plan').map((m) => m.selector)).toEqual([
      'body:nth-of-type(1) > h1:nth-of-type(1)',
      'body:nth-of-type(1) > p:nth-of-type(1) > b:nth-of-type(1)',
    ])
  })

  it('matches case when asked', () => {
    expect(findInHtml(html, 'Plan', { matchCase: true })).toHaveLength(1)
  })

  it('matches whole words when asked, bounded only where the query itself is a word', () => {
    const words = doc('<p>plan planner replan plan-b план планы 4.99!</p>')
    expect(findInHtml(words, 'plan', { wholeWords: true }).map((m) => m.after.slice(0, 3))).toEqual([' pl', '-b '])
    expect(findInHtml(words, 'план', { wholeWords: true })).toHaveLength(1)
    expect(findInHtml(words, '.99', { wholeWords: true })).toHaveLength(1)
    expect(bodyOf(replaceInHtml(doc('<p>plan planner</p>'), 'plan', 'tier', { wholeWords: true })!.html)).toBe(
      '<p>tier planner</p>',
    )
  })

  it('carries the text around the match', () => {
    const [first] = findInHtml(html, 'plan')
    expect(first).toMatchObject({ before: 'Pricing ', text: 'plan', after: '' })
  })

  it('cuts long text before a match at a word, so a narrow row still shows the match', () => {
    const [hit] = findInHtml(doc('<p>Everything a growing team needs in one plan.</p>'), 'plan')
    expect(hit).toMatchObject({ before: '…needs in one ', text: 'plan', after: '.' })
  })

  it('numbers the first match after what one replacement put in, as the new text is searched', () => {
    const next = (body: string, query: string, replacement: string, only: number) =>
      replaceInHtml(doc(body), query, replacement, { only })!.next
    expect(next('<p>cat</p><p>cat cat</p>', 'cat', 'dog', 1)).toBe(1)
    expect(next('<p>cat</p><p>cat cat</p>', 'cat', 'cat cat', 1)).toBe(3)
    /* the new text and the letter beside it make a match, and the next paragraph's stays the second */
    expect(next('<p>aaa</p><p>aa</p>', 'aa', 'a', 0)).toBe(1)
    expect(next('<p data-doop-locked="true">cat</p><p>cat</p>', 'cat', '', 1)).toBe(1)
  })
})

describe('replaceInHtml', () => {
  it('replaces every match, or only the one named', () => {
    const html = doc('<p>cat cat</p><p>cat</p>')
    expect(bodyOf(replaceInHtml(html, 'cat', 'dog')!.html)).toBe('<p>dog dog</p><p>dog</p>')
    expect(bodyOf(replaceInHtml(html, 'cat', 'dog', { only: 1 })!.html)).toBe('<p>cat dog</p><p>cat</p>')
    expect(bodyOf(replaceInHtml(html, 'cat', 'dog', { only: 2 })!.html)).toBe('<p>cat cat</p><p>dog</p>')
  })

  it('counts what it replaced and refuses a miss', () => {
    expect(replaceInHtml(doc('<p>a a</p>'), 'a', 'b')!.count).toBe(2)
    expect(replaceInHtml(doc('<p>a</p>'), 'z', 'b')).toBeNull()
  })

  it('counts only changed matches and keeps their original numbering', () => {
    const html = '<p>Price price</p>'
    expect(replaceInHtml(html, 'price', 'Price', { only: 0 })).toBeNull()
    const all = replaceInHtml(html, 'price', 'Price')!
    expect(all.count).toBe(1)
    expect(bodyOf(all.html)).toBe('<p>Price Price</p>')
    expect(replaceInHtml(html, 'price', 'Price', { only: 1 })).toMatchObject(all)
  })

  it('leaves markup that looks like the query alone', () => {
    const html = doc('<p class="cat">cat</p>')
    expect(bodyOf(replaceInHtml(html, 'cat', 'dog')!.html)).toBe('<p class="cat">dog</p>')
  })

  it('finds text in a locked layer but never replaces it, keeping the numbering', () => {
    const html = doc('<p data-doop-locked="true">cat</p><p>cat</p>')
    expect(findInHtml(html, 'cat').map((m) => m.locked)).toEqual([true, false])
    expect(bodyOf(replaceInHtml(html, 'cat', 'dog')!.html)).toBe('<p data-doop-locked="true">cat</p><p>dog</p>')
    expect(replaceInHtml(html, 'cat', 'dog', { only: 0 })).toBeNull()
    expect(bodyOf(replaceInHtml(html, 'cat', 'dog', { only: 1 })!.html)).toBe(
      '<p data-doop-locked="true">cat</p><p>dog</p>',
    )
  })

  it('searches linked text without writing through roots, children or nested instances', () => {
    const linked =
      '<article data-doop-instance="card">cat<span data-doop-prop="label">cat</span>' +
      '<b data-doop-instance="badge">cat</b></article>'
    const ordinary = '<p data-doop-detached-from="card.1">cat</p><p>cat</p>'
    const html = doc(linked + ordinary)
    expect(findInHtml(html, 'cat').map((hit) => hit.locked)).toEqual([true, true, true, false, false])
    for (const only of [0, 1, 2]) expect(replaceInHtml(html, 'cat', 'dog', { only })).toBeNull()
    expect(bodyOf(replaceInHtml(html, 'cat', 'dog', { only: 4 })!.html)).toBe(
      linked + '<p data-doop-detached-from="card.1">cat</p><p>dog</p>',
    )
    const all = replaceInHtml(html, 'cat', 'dog')!
    expect(all.count).toBe(2)
    expect(bodyOf(all.html)).toBe(linked + ordinary.replaceAll('cat', 'dog'))
  })

  it('does not submit a rewrite for a page of protected matches', () => {
    const html = doc(
      '<p data-doop-instance="a">cat</p><p data-doop-lost-use="b">cat</p><doop-use component="c">cat</doop-use>',
    )
    expect(findInHtml(html, 'cat')).toHaveLength(3)
    expect(replaceInHtml(html, 'cat', 'dog')).toBeNull()
  })

  it('keeps offsets where lower-casing changes a string’s length', () => {
    const html = doc('<p>İ cat!</p>')
    expect(findInHtml(html, 'CAT')[0]).toMatchObject({ before: 'İ ', text: 'cat', after: '!' })
    expect(bodyOf(replaceInHtml(html, 'CAT', 'dog')!.html)).toBe('<p>İ dog!</p>')
  })

  it('finds regular-expression characters literally', () => {
    expect(bodyOf(replaceInHtml(doc('<p>a.b (c)</p>'), '(c)', '[d]')!.html)).toBe('<p>a.b [d]</p>')
  })
})
