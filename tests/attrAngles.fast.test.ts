import { describe, expect, it } from 'vitest'
import { parseFragment, serialize } from 'parse5'
import { comparableMarkup, findInComparable, sameMarkup, sameMarkupList } from '../shared/attrAngles.ts'

/**
 * `<` and `>` in attribute values (shared/attrAngles.ts). parse5 up to 8.0 wrote them as they
 * are; parse5 8.1 and current browsers write `&lt;` and `&gt;`, after the HTML Standard's
 * serializer. Each pair below is one element as the two wrote it; the older text is literal
 * here, since no serializer in this repository produces it any more.
 */

const PAIRS: [name: string, older: string, newer: string][] = [
  [
    'a Tailwind child selector in a class',
    '<div class="flex [&amp;>svg]:size-4 group-data-[state=open]>x">a &lt; b &gt; c</div>',
    '<div class="flex [&amp;&gt;svg]:size-4 group-data-[state=open]&gt;x">a &lt; b &gt; c</div>',
  ],
  [
    'markup kept as JSON in an attribute',
    '<div data-doop-overrides="{&quot;k&quot;:{&quot;html&quot;:&quot;<p class=\\&quot;a>b\\&quot;>x</p>&quot;}}"></div>',
    '<div data-doop-overrides="{&quot;k&quot;:{&quot;html&quot;:&quot;&lt;p class=\\&quot;a&gt;b\\&quot;&gt;x&lt;/p&gt;&quot;}}"></div>',
  ],
  [
    'a document in srcdoc and an expression in an Alpine attribute',
    '<iframe srcdoc="<svg><path d=&quot;M0 0&quot;/></svg>"></iframe><b x-show="count > 1 &amp;&amp; a < b">n</b>',
    '<iframe srcdoc="&lt;svg&gt;&lt;path d=&quot;M0 0&quot;/&gt;&lt;/svg&gt;"></iframe><b x-show="count &gt; 1 &amp;&amp; a &lt; b">n</b>',
  ],
  [
    'an attribute that holds the text of an escape',
    '<a title="&amp;lt; is written <">k</a>',
    '<a title="&amp;lt; is written &lt;">k</a>',
  ],
]

describe('comparableMarkup', () => {
  it.each(PAIRS)('reads %s the same from either serializer', (_name, older, newer) => {
    expect(comparableMarkup(newer)).toBe(older)
    expect(comparableMarkup(older)).toBe(older)
    expect(sameMarkup(older, newer)).toBe(true)
    /* the newer text is what this repository's parse5 writes, of either */
    expect(serialize(parseFragment(older))).toBe(newer)
    expect(serialize(parseFragment(newer))).toBe(newer)
  })

  it('touches nothing that is not an attribute value', () => {
    const untouched = [
      '<p>1 &lt; 2 &gt; 0, and class="a&gt;b" as text</p>',
      '<script>const s = "<b title=\\"&gt;\\">"; if (a &lt; b) {}</script>',
      '<style>a::after { content: "&gt;" } [title="&lt;"] { color: red }</style>',
      '<!-- <b title="&gt;"> -->',
      '<textarea><b title="&gt;"></textarea><title><i title="&lt;"></title>',
      /* no quote opens a value here, so `&gt;` is the unquoted value's own text */
      '<b title=&gt;>x</b>',
    ]
    for (const html of untouched) expect(comparableMarkup(html)).toBe(html)
  })

  it('reads single-quoted values, and a `>` in one value before an escape in the next', () => {
    expect(comparableMarkup(`<b data-a='x>y' title='&lt;i&gt;' class="k">`)).toBe(
      `<b data-a='x>y' title='<i>' class="k">`,
    )
  })

  it('reads the markup an overrides attribute holds, whose own escapes are one level down', () => {
    /* a slot's content kept on a template's <doop-use>, from a canvas each parse5 wrote
       (tests/fixtures/parse5-8.0/canvas.json, and the same canvas made on 8.1) */
    const slot = (open: string, close: string, classAngle: string) =>
      `<doop-use component="cyvbz6f87d" data-doop-part="daod" overrides="{&quot;zeke&quot;:{&quot;use&quot;:{&quot;parts&quot;:{&quot;xulr&quot;:{&quot;slot&quot;:&quot;${open}p class=\\&quot;[&amp;amp;${classAngle}b]:font-bold\\&quot; title=\\&quot;x &amp;amp; y\\&quot;${close}Filled ${open}b${close}in${open}/b${close} &amp;gt; &amp;amp;${open}/p${close}&quot;}},&quot;props&quot;:{&quot;title&quot;:&quot;On shelf&quot;}}}}"></doop-use>`
    const older = slot('<', '>', '>')
    const newer = slot('&lt;', '&gt;', '&amp;gt;')
    /* the engine's own writer of a reference (a frame at rest, what agents read): `<` escaped, `>` not */
    const reference = slot('&lt;', '>', '&amp;gt;')
    expect(comparableMarkup(newer)).toBe(older)
    expect(comparableMarkup(older)).toBe(older)
    expect(comparableMarkup(reference)).toBe(older)
    /* the `&amp;gt;` that is the slot's text (`&gt;` there, a `>` on the page) stays what it is */
    expect(older).toContain('</b> &amp;gt; &amp;amp;</p>')
    expect(sameMarkup(newer, newer.replace('Filled', 'Emptied'))).toBe(false)
  })

  it('reads an instance’s marker the same way, and no other attribute', () => {
    const value = '{&quot;k&quot;:{&quot;html&quot;:&quot;&lt;i title=\\&quot;a&amp;gt;b\\&quot;&gt;&lt;/i&gt;&quot;}}'
    expect(comparableMarkup(`<div data-doop-overrides="${value}">`)).toBe(
      '<div data-doop-overrides="{&quot;k&quot;:{&quot;html&quot;:&quot;<i title=\\&quot;a>b\\&quot;></i>&quot;}}">',
    )
    /* on anything but a <doop-use>, `overrides` is an attribute like any other */
    expect(comparableMarkup(`<div overrides="${value}">`)).toBe(
      '<div overrides="{&quot;k&quot;:{&quot;html&quot;:&quot;<i title=\\&quot;a&amp;gt;b\\&quot;></i>&quot;}}">',
    )
    /* not JSON (written by hand, cut off): its own escapes only */
    expect(comparableMarkup('<doop-use overrides="{&quot;k&quot;: &amp;gt; &lt;">')).toBe(
      '<doop-use overrides="{&quot;k&quot;: &amp;gt; <">',
    )
  })

  it('tells different markup apart', () => {
    expect(sameMarkup('<b title="&lt;">x</b>', '<b title="&gt;">x</b>')).toBe(false)
    /* in text an escape is the only way to write the character: these are two texts */
    expect(sameMarkup('<p>&amp;gt;</p>', '<p>&gt;</p>')).toBe(false)
    expect(sameMarkup('<b title="&amp;gt;">x</b>', '<b title="&gt;">x</b>')).toBe(false)
  })

  it('compares lists of tags one by one', () => {
    const older = ['<link href="/a.css">', '<meta name="x" content="a>b">']
    const newer = ['<link href="/a.css">', '<meta name="x" content="a&gt;b">']
    expect(sameMarkupList(older, newer)).toBe(true)
    expect(sameMarkupList(older, newer.slice(0, 1))).toBe(false)
    expect(sameMarkupList(older, [...newer].reverse())).toBe(false)
  })
})

describe('findInComparable', () => {
  const html =
    '<main><p>a &gt; b</p><i class="[&amp;&gt;svg]:size-4" title="&lt;x&gt;">one</i><i class="[&amp;&gt;b]:p-1">two</i></main>'

  it('finds text written with the characters themselves, as offsets into the source', () => {
    const found = findInComparable(html, 'class="[&amp;>svg]:size-4" title="<x>">one')
    expect(found?.count).toBe(1)
    expect(html.slice(found!.start, found!.end)).toBe('class="[&amp;&gt;svg]:size-4" title="&lt;x&gt;">one')
  })

  it('ends a match on an escape at the escape’s end, and starts one at its start', () => {
    const found = findInComparable(html, '>svg]:size-4" title="<x>')
    expect(html.slice(found!.start, found!.end)).toBe('&gt;svg]:size-4" title="&lt;x&gt;')
  })

  it('counts every place the text stands', () => {
    expect(findInComparable(html, '[&amp;>')?.count).toBe(2)
  })

  it('finds nothing where the text is not, and never reads text content as an attribute', () => {
    expect(findInComparable(html, 'class="[&amp;>nav]"')).toBeUndefined()
    expect(findInComparable(html, '<p>a > b</p>')).toBeUndefined()
    expect(findInComparable('<p class="plain">x</p>', 'class="plain"')).toBeUndefined()
  })
})
