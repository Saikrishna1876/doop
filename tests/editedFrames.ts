import type { ComponentDef } from '../shared/components.ts'
import { blankComponent, prepareFrameHtml, type FrameWriteStore } from '../shared/framePipeline.ts'

/* Frames of every shape a component takes, and edits of every kind an editor, an agent or a
   broken client makes to one: what the tests that hold a short way of converting or preparing
   a frame against the whole way of doing it run over. */

export const defs: ComponentDef[] = []
export const store: FrameWriteStore = {
  canvasId: 'canvas',
  components: () => defs,
  frameHtml: () => undefined,
  frameHoldsMain: () => false,
  saveComponent(def) {
    const at = defs.findIndex((each) => each.id === def.id)
    if (at === -1) defs.push(def)
    else defs[at] = def
  },
  leanFrames: true,
  compactFrames: true,
}

export function define(id: string, name: string, html: string) {
  store.saveComponent(blankComponent(() => id, { name, by: 'Ada', now: 1 }))
  const main = html.replace(/^<(\w+)/, `<$1 data-doop-component="${id}"`)
  const wrapped = html.startsWith('<tr') ? `<table><tbody>${main}</tbody></table>` : main
  prepareFrameHtml(store, 'mains', `<!doctype html><html><head></head><body>${wrapped}</body></html>`, 'Ada')
}

define('cicon00001', 'Icon', '<svg class="icon" viewBox="0 0 24 24"><path d="M3 8h10"></path></svg>')
define(
  'cbutton001',
  'Button',
  '<button class="btn"><doop-use component="Icon"></doop-use><span data-doop-prop="label">Go</span></button>',
)
define(
  'ccard00001',
  'Card',
  '<article class="card"><h3 data-doop-prop="title">Title</h3><div data-doop-slot="body"><p>Body</p></div><doop-use component="Button" label="Open"></doop-use></article>',
)
define('crow000001', 'Row', '<tr class="row"><td data-doop-prop="name">Name</td><td><b>1</b></td></tr>')

const document = (body: string) =>
  `<!doctype html><html><head><style>.a > .b { color: red }</style></head><body>${body}</body></html>`
export const prepared = (html: string, prior = '') => prepareFrameHtml(store, 'frame', html, 'Ada', prior).html

export const DOCUMENTS = {
  icons: document(`<main>${'<doop-use component="Icon"></doop-use>\n'.repeat(12)}<p>Text</p></main>`),
  cards: document(
    [0, 1, 2, 3]
      .map(
        (at) =>
          `<section><h2>Part ${at}</h2><doop-use component="Card" title="Card ${at}"><p>Item ${at}</p><doop-use component="Button" label="In ${at}"></doop-use></doop-use></section>`,
      )
      .join('\n'),
  ),
  table: document(
    `<table><tbody>${[0, 1, 2, 3, 4].map((at) => `<doop-use component="Row" name="Row ${at}"></doop-use>`).join('')}</tbody></table><p>After</p>`,
  ),
  touching: document(`${'<doop-use component="Button" label="Same"></doop-use>'.repeat(6)}`),
}

/** A generator of its own per seed, so a failure names the run that found it. */
export function numbers(seed: number) {
  let state = seed
  return (below: number) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) & 0x7fffffff
    return (state >> 8) % below
  }
}

type Pick = (below: number) => number
const oneOf = <T>(pick: Pick, list: readonly T[]) => list[pick(list.length)]!
export const positions = (html: string, pattern: RegExp) => [...html.matchAll(pattern)].map((match) => match.index)
export const insertAt = (html: string, at: number, text: string) => html.slice(0, at) + text + html.slice(at)

/** Edits a browser's save or an agent's can make: the result is read through the write
 *  pipeline, as a save is. */
export const EDITS: Record<string, (html: string, pick: Pick) => string> = {
  'text between tags': (html, pick) => insertAt(html, oneOf(pick, positions(html, /(?<=>)(?=[^<>]*<\/)/g)), 'typed '),
  'an attribute': (html, pick) =>
    insertAt(html, oneOf(pick, positions(html, /(?<=<(?:p|h2|span|h3|td|b))(?=[ >])/g)), ' style="color:red"'),
  'a new element': (html, pick) =>
    insertAt(
      html,
      oneOf(pick, positions(html, /(?=<(?:main|section|p|table|h2)[ >])/g)),
      '<div class="new"><i>new</i></div>',
    ),
  'a new instance': (html, pick) =>
    insertAt(
      html,
      oneOf(pick, positions(html, /(?=<(?:main|section|p|h2)[ >])/g)),
      '<doop-use component="Card" title="New"></doop-use>',
    ),
  'an element deleted': (html, pick) => {
    const found = [...html.matchAll(/<(p|h2|section|article|button|svg|tr)[ >][^]*?<\/\1>/g)]
    const gone = oneOf(pick, found)
    return html.slice(0, gone.index) + html.slice(gone.index + gone[0].length)
  },
  'an element copied': (html, pick) => {
    const copied = oneOf(pick, [...html.matchAll(/<(p|h2|section|article|button|svg|tr)[ >][^]*?<\/\1>/g)])
    return insertAt(html, copied.index, copied[0])
  },
  'two places at once': (html) =>
    html
      .replace('Same', 'First')
      .replace(/Same(?![^]*Same)/, 'Last')
      .replace('Part 0', 'P')
      .replace('Item 3', 'I'),
  nothing: (html) => html,
}

/** Text that changes how what follows it is read, saved as it is. */
export const BREAKS = [
  '<!-- open',
  '<div title="open',
  '<textarea>',
  '<script>',
  '<style>',
  '<title>',
  '<plaintext>',
  '<table>',
  '</main></section>',
  '<select>',
  '<',
  '<div',
  '--><!--',
  '<!-->',
  "<b it's>",
  '<template>',
  '<svg><title>',
]
