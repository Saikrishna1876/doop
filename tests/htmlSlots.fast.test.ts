import { parse, type DefaultTreeAdapterTypes as Tree } from 'parse5'
import { describe, expect, it } from 'vitest'
import { bodySlots, headSlots, placeInHead } from '../shared/htmlSlots.ts'
import { htmlTokens, opaqueRanges } from '../shared/htmlTokens.ts'

/**
 * Where shared/htmlSlots.ts puts a tag, checked against parse5: for every document below, a
 * probe placed first in the head must be the first element the parser puts in the head, and one
 * placed last the last. The rows are the documents the regex copies it replaced got wrong (a
 * `<header>` with no `<head>`, `</head>` in a comment, a script or an attribute) beside the
 * ordinary ones they got right.
 */

const PROBE = '<meta name="doop-probe">'

const isElement = (node: Tree.ChildNode | Tree.ParentNode): node is Tree.Element => 'tagName' in node

const isProbe = (node: Tree.ChildNode) =>
  isElement(node) && node.tagName === 'meta' && node.attrs.some((attr) => attr.value === 'doop-probe')

/** Where the parser put the probe: its parent, and whether it is the parent's first or last element. */
function probeIn(html: string): { parent: string; first: boolean; last: boolean } {
  const doc = parse(html)
  const stack: Tree.ParentNode[] = [doc]
  while (stack.length) {
    const node = stack.pop()!
    const elements = node.childNodes.filter(isElement)
    const at = elements.findIndex(isProbe)
    if (at !== -1) {
      return { parent: (node as Tree.Element).tagName, first: at === 0, last: at === elements.length - 1 }
    }
    for (const child of node.childNodes) if (isElement(child)) stack.push(child)
  }
  throw new Error(`no probe in ${html}`)
}

const DOCUMENTS: [string, string][] = [
  ['a whole document', '<!doctype html><html><head><title>t</title></head><body><p>x</p></body></html>'],
  ['a <header> and no <head>', '<!doctype html><html><body><header>Logo</header></body></html>'],
  ['a fragment that opens with a <header>', '<header class="nav">Logo</header><main>Hi</main>'],
  ['a fragment', '<div>hi</div>'],
  ['text alone', 'Hello'],
  ['nothing', ''],
  ['a doctype alone', '<!doctype html>'],
  [
    'a comment holding <head> before the real one',
    '<!doctype html><!-- copy <head> from the template --><html><head></head><body>x</body></html>',
  ],
  [
    'a comment holding </head> inside the head',
    '<!doctype html><html><head><!-- </head> --><title>t</title></head><body></body></html>',
  ],
  [
    'a script string holding </head>',
    '<html><head><script>s="</head>"</script><style>a{}</style></head><body></body></html>',
  ],
  ['attribute values holding <head> and </head>', '<html data-x="<head>"><body><p title="</head>">x</p></body></html>'],
  ['uppercase tags', '<!DOCTYPE HTML><HTML><HEAD><TITLE>t</TITLE></HEAD><BODY></BODY></HTML>'],
  [
    'a head tag with attributes and line breaks',
    '<html>\n<head data-x="a>b">\n<meta charset="utf-8">\n</head>\n<body></body></html>',
  ],
  ['a head never closed', '<html><head><style>a{}</style><body><p>x</p></body></html>'],
  ['head content with no head tag', '<!doctype html><meta charset="utf-8"><title>t</title><p>x</p>'],
  [
    'a template in the head holding a div',
    '<html><head><template><div>x</div></template><link rel="x" href="y"></head><body></body></html>',
  ],
  ['a <head> after body content, which the parser ignores', '<div>x</div><head><style>a{}</style></head>'],
  [
    'a <head> after head content, which the parser ignores',
    '<title>t</title><head><meta charset="utf-8"></head><p>x</p>',
  ],
  ['a comment before everything', '<!-- built by x --><html><head></head><body></body></html>'],
  ['leading white space', '\n  <!doctype html>\n<html>\n<head>\n<title>t</title>\n</head>\n<body></body></html>'],
  ['a custom element named like the head', '<html><body><head-up>x</head-up></body></html>'],
  ['a title holding <head>', '<html><title><head></title><body></body></html>'],
  ['a noscript in the head holding a div', '<html><head><noscript><div>x</div></noscript></head><body></body></html>'],
  ['text right after the doctype', '<!doctype html>Hello <b>there</b>'],
  ['an empty comment', '<!--><html><head></head><body></body></html>'],
  [
    'white space written as character references in the head',
    '<html><head>&#32;<style>.x{color:red}</style>&#x9;&Tab;&NewLine;&#10<link rel="x" href="y"></head><body></body></html>',
  ],
  [
    'a no-break space in the head, which is text',
    '<html><head><title>t</title>&nbsp;<style>a{}</style></head><body></body></html>',
  ],
  [
    'a > inside a quoted doctype identifier, which ends the doctype',
    '<!doctype html SYSTEM "a>b"><html><head></head><body></body></html>',
  ],
  [
    'a non-ASCII character that lowercases longer',
    '<!doctype html><html><head><title>İİİ</title></head><body>İ</body></html>',
  ],
]

describe('placeInHead', () => {
  it.each(DOCUMENTS)('puts a tag first in the head of %s', (_, html) => {
    expect(probeIn(placeInHead(html, PROBE, 'start'))).toMatchObject({ parent: 'head', first: true })
  })

  it.each(DOCUMENTS)('puts a tag last in the head of %s', (_, html) => {
    expect(probeIn(placeInHead(html, PROBE, 'end'))).toMatchObject({ parent: 'head', last: true })
  })

  it('changes nothing else in the document', () => {
    for (const [, html] of DOCUMENTS) {
      for (const where of ['start', 'end'] as const) {
        const out = placeInHead(html, PROBE, where)
        const at = out.indexOf(PROBE)
        expect(out.slice(0, at) + out.slice(at + PROBE.length)).toBe(html)
      }
    }
  })

  it('never puts a <header> document’s tags inside the header', () => {
    expect(placeInHead('<header class="nav">Logo</header>', PROBE)).toBe(`${PROBE}<header class="nav">Logo</header>`)
    expect(placeInHead('<!doctype html><html><body><header>Logo</header></body></html>', PROBE)).toBe(
      `<!doctype html><html>${PROBE}<body><header>Logo</header></body></html>`,
    )
  })

  it('puts a tag after the doctype, never ahead of it (quirks mode)', () => {
    expect(placeInHead('<!doctype html>', PROBE)).toBe(`<!doctype html>${PROBE}`)
    expect(placeInHead('<!doctype html><p>x</p>', PROBE, 'end')).toBe(`<!doctype html>${PROBE}<p>x</p>`)
  })
})

describe('headSlots mid-stream', () => {
  /* a stream cut anywhere: the place never splits what is still being written */
  const STREAMED: [string, string, number, number][] = [
    ['a half-written <html>', '<!doctype html><ht', 15, 15],
    ['a lone <', '<!doctype html><', 15, 15],
    ['a half-written <head>', '<!doctype html><html><head', 21, 21],
    ['a title still arriving', '<!doctype html><html><head><title>Hi', 27, 27],
    ['an attribute value still arriving', '<html><head><meta name="a" content="b>', 12, 12],
    ['a comment still arriving', '<html><head><meta charset="utf-8"><!-- </head>', 12, 34],
    ['a script whose end tag is still arriving', '<html><head><script>let s = 1</script', 12, 12],
    ['a head whose content has all arrived', '<html><head><meta charset="utf-8">', 12, 34],
  ]

  it.each(STREAMED)('places around %s', (_, html, start, end) => {
    expect(headSlots(html)).toMatchObject({ start, end })
  })
})

describe('bodySlots', () => {
  it('finds the body tags the parser would, past comments, scripts and attributes', () => {
    const html =
      '<html><head><title><body></title></head><body data-x="</body>"><!-- </body> --><p>x</p><script>"</body>"</script></body></html>'
    const { openEnd, close } = bodySlots(html)
    expect(probeIn(html.slice(0, openEnd) + PROBE + html.slice(openEnd))).toMatchObject({ parent: 'body', first: true })
    expect(probeIn(html.slice(0, close) + PROBE + html.slice(close))).toMatchObject({ parent: 'body', last: true })
  })

  it('finds none in a fragment', () => {
    expect(bodySlots('<header>x</header><!-- <body> -->')).toEqual({})
  })
})

describe('htmlTokens', () => {
  it('reads tags, comments and raw text as the parser does', () => {
    const html = '<!DOCTYPE html><P title="a>b" it\'s>x<!--c--><SCRIPT>"</p>"</SCRIPT></p>'
    expect(
      [...htmlTokens(html)].map((token) =>
        token.kind === 'tag' ? `${token.closing ? '/' : ''}${token.name}` : token.kind,
      ),
    ).toEqual(['doctype', 'p', 'text', 'comment', 'script', 'text', '/script', '/p'])
  })

  it('counts a comment written inside an attribute value as text of the attribute', () => {
    const html = '<p title="<!--">x</p><doop-use component="a"></doop-use><!-- c -->'
    expect(opaqueRanges(html)).toEqual([[html.indexOf('<!-- c'), html.length]])
  })

  it('ends a comment where the tokenizer does', () => {
    expect(opaqueRanges('<!-->a<!--->b<!--c--!>d')).toEqual([
      [0, 5],
      [6, 12],
      [13, 22],
    ])
  })
})
