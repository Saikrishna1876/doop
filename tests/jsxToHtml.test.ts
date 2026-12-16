import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { JsxError, jsxToHtml } from '../shared/jsxToHtml.ts'
import { parsed, reactMarkup } from './support/jsxOracle.ts'

const FIXTURES = 'tests/fixtures/paper'

describe('static JSX to HTML', () => {
  const designs = readdirSync(FIXTURES).filter((file) => file.endsWith('.jsx'))

  it.each(designs)('writes %s as React DOM renders it', (file) => {
    const source = readFileSync(join(FIXTURES, file), 'utf8')
    expect(parsed(jsxToHtml(source))).toBe(parsed(reactMarkup(source)))
  })

  it.each([
    ['text across lines', '<p>\n  one\n  two   three\n</p>'],
    ['text beside an element', '<p>a <b>b</b> c\n  <i>d</i>\n</p>'],
    ['entities', '<p title="a &quot;b&quot; &amp; c">&lt;tag&gt; &copy; &#169; &#xA9; &nope; &nbsp;x</p>'],
    ['expression text', "<p>{'a  b'}{\"c\\n\\u00e9\"}{`d`}{1.5}{-2}{true}{null}{undefined}{[1, 'x', null]}</p>"],
    [
      'lengths and numbers',
      '<div style={{ width: 10, height: 0, lineHeight: 1.5, opacity: 0.5, zIndex: 3, flex: 1, margin: -4, top: 1.5, fontWeight: 600, aspectRatio: 2 }} />',
    ],
    [
      'style names',
      "<div style={{ WebkitLineClamp: 2, msTransform: 'none', MozAppearance: 'none', float: 'left', '--gap': 8, '--tone': ' red ', borderTopLeftRadius: 4, color: '', display: null, content: '\"x\"' }} />",
    ],
    [
      'boolean attributes',
      '<div hidden><input disabled checked={false} readOnly required={true} /><video autoPlay muted loop playsInline controls={false} /><details open /></div>',
    ],
    [
      'spelled booleans',
      '<div contentEditable={false} draggable spellCheck={false} aria-hidden={true} aria-busy={false} data-on={true} data-off={false} title={true} id={false} />',
    ],
    [
      'renamed attributes',
      '<label htmlFor="a" className="b c" tabIndex={-1}><img sizes="100vw" crossOrigin="anonymous" alt="" /><td colSpan={2} rowSpan="3" /></label>',
    ],
    [
      'left out of markup',
      '<a key="k" ref={(node) => { held = node }} onClick={() => { go(\'}\') }} onMouseEnter={() => enter(`${\'}\'}`)} suppressHydrationWarning href="#">x</a>',
    ],
    [
      'svg',
      '<svg viewBox="0 0 10 10" preserveAspectRatio="xMidYMid meet"><defs><clipPath id="c" clipPathUnits="userSpaceOnUse"><rect width="5" height="5" /></clipPath><filter id="f"><feGaussianBlur stdDeviation="2" /></filter></defs><g clipPath="url(#c)" fillRule="evenodd" strokeDashoffset={2}><use xlinkHref="#a" /><text fontFamily="serif" fontSize={4} dominantBaseline="middle">t</text></g><foreignObject width="10" height="10"><div className="in" tabIndex={0}>html</div></foreignObject></svg>',
    ],
    ['void elements', '<div><br /><hr /><img alt="" /><input /><wbr /></div>'],
    ['a fragment', '<><i>a</i><>b<b>c</b></></>'],
    ['escaping', "<p title={'<\"&\\'>'}>{'<script>&\"'}</p>"],
    ['raw markup', "<div dangerouslySetInnerHTML={{ __html: '<b>bold</b> & <i>it</i>' }} />"],
    [
      'a stylesheet',
      '<div><style>{\'.a > .b { color: red } .c::before { content: "&" }\'}</style><p className="a"><span className="b">x</span></p></div>',
    ],
  ])('%s', (_name, source) => {
    expect(parsed(jsxToHtml(source))).toBe(parsed(reactMarkup(source)))
  })

  it('reads the lone parenthesised expression Paper answers', () => {
    expect(jsxToHtml('(\n  <p style={{ color: "red" }}>Hi</p>\n)\n')).toBe('<p style="color:red">Hi</p>')
  })

  it('reads past comments after the design', () => {
    expect(jsxToHtml('( <p>Hi</p> ); // exported design\n/* return <b>old</b> */\n')).toBe('<p>Hi</p>')
  })

  it('reads the markup out of a component', () => {
    expect(jsxToHtml('const A = () => <p>hi</p>')).toBe('<p>hi</p>')
    expect(jsxToHtml('export default function A() {\n  return (\n    <p>hi</p>\n  );\n}')).toBe('<p>hi</p>')
  })

  it.each([
    ['a variable', '<p>{name}</p>', /expression/],
    ['a call', '<ul>{items.map((item) => <li>{item}</li>)}</ul>', /expression/],
    ['a computed style', '<p style={{ width: size * 2 }} />', /expression/],
    ['a component', '<Card title="x" />', /component/],
    ['a spread', '<p {...props} />', /spread/],
    ['an open tag', '<div><p>x</div>', /closes <p>/],
    ['no JSX', 'const a = 1', /no JSX/],
    [
      'a file of two components',
      'function Helper() { return <span>helper</span> }\nexport default () => <main>design</main>',
      /more than one component/,
    ],
    ['an expression that goes on', '( <p>one</p> ) + more', /only one expression/],
  ])('refuses %s and says where', (_name, source, message) => {
    expect(() => jsxToHtml(source)).toThrow(JsxError)
    expect(() => jsxToHtml(source)).toThrow(message)
  })
})
