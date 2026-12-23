import { beforeEach, describe, expect, it } from 'vitest'
import { sameMarkup } from '../shared/attrAngles.ts'
import { compactDocument, contextOfDefs, escapeAttr } from '../shared/componentEngine.ts'
import type { ComponentDef } from '../shared/components.ts'
import { blankComponent, prepareFrameHtml, type FrameWriteStore } from '../shared/framePipeline.ts'
import { restingHtml } from '../shared/frameRest.ts'
import { wakingHtml } from '../shared/frameWake.ts'
import { sameStored, slotsAsEdited, withoutSlotKeys } from '../shared/slotKeys.ts'

/* What an instance puts in a slot is stored by the slot's key beside its name, so it is still in
   that slot when a page is read after the component was changed. */

let defs: ComponentDef[]
let mains: Record<string, string>
const store: FrameWriteStore = {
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

const body = (html: string) => `<!doctype html><html><head></head><body>${html}</body></html>`
const written = (html: string, prior = '') => prepareFrameHtml(store, 'frame', html, 'Ada', prior).html

/** Edit a component's main as it stands, its part keys with it. */
function edit(id: string, change: (main: string) => string) {
  const main = change(mains[id]!)
  expect(main).not.toBe(mains[id])
  mains[id] = prepareFrameHtml(store, `main-${id}`, main, 'Ada', mains[id]).html
}

function define(id: string, name: string, html: string) {
  store.saveComponent(blankComponent(() => id, { name, by: 'Ada', now: 1 }))
  const main = body(html.replace(/^<(\w+)/, `<$1 data-doop-component="${id}"`))
  mains[id] = prepareFrameHtml(store, `main-${id}`, main, 'Ada').html
}

const PANEL = 'cpanel0001'
const SHELL = 'cshell0001'

beforeEach(() => {
  defs = []
  mains = {}
  define(
    PANEL,
    'Panel',
    '<section><header data-doop-slot="top"><p>Top</p></header><div data-doop-slot="body"><p>Body</p></div></section>',
  )
  define(
    SHELL,
    'Shell',
    '<main><doop-use component="Panel"><template slot="top"><b>Shell top</b></template></doop-use></main>',
  )
})

const FILLED =
  '<doop-use component="Panel"><template slot="top"><i>My top</i></template><template slot="body"><i>My body</i></template></doop-use>'

/** What each slot's element of the first panel shows, its markup aside. */
function shown(html: string) {
  const inside = (tag: string) =>
    new RegExp(`<${tag}(?=[ >])[^>]*>([^]*?)</${tag}>`).exec(html)?.[1]?.replace(/<[^>]*>/g, '')
  return { header: inside('header'), div: inside('div') }
}

const rename = (from: string, to: string) => (html: string) =>
  html.replace(`data-doop-slot="${from}"`, `data-doop-slot="${to}"`)
const swapNames = (html: string) => rename('x', 'body')(rename('body', 'top')(rename('top', 'x')(html)))
const without = (tag: string) => (html: string) => html.replace(new RegExp(`<${tag}[ >][^]*?</${tag}>`), '')
const read = (stored: string) => wakingHtml(stored, defs, 'frame')

describe('content in a slot, read after its component changed', () => {
  const both = { header: 'My top', div: 'My body' }
  it.each<[string, (html: string) => string, ReturnType<typeof shown>]>([
    ['the first slot was renamed', rename('top', 'head'), both],
    ['the second slot was renamed', rename('body', 'main'), both],
    ['the two swapped names', swapNames, both],
    ['the first slot was removed', without('header'), { header: undefined, div: 'My body' }],
    ['the second slot was removed', without('div'), { header: 'My top', div: undefined }],
    [
      'the slots changed places',
      (html) => {
        const [header] = /<header[^]*<\/header>/.exec(html)!
        return html.replace(header, '').replace('</section>', `${header}</section>`)
      },
      both,
    ],
  ])('is where it was put when %s', (_what, change, expected) => {
    const view = written(body(FILLED))
    const stored = restingHtml(view, defs)
    expect(shown(read(stored))).toEqual(both)
    edit(PANEL, change)
    expect(shown(read(stored))).toEqual(expected)
    /* as an open page shows it */
    expect(shown(written(view, view))).toEqual(expected)
  })

  it('stays stored while its slot is gone, and is back with it', () => {
    const stored = restingHtml(written(body(FILLED)), defs)
    const before = [...defs]
    edit(PANEL, without('div'))
    expect(read(stored)).not.toContain('My body')
    expect(stored).toContain('My body')
    defs = before
    expect(shown(read(stored))).toEqual({ header: 'My top', div: 'My body' })
  })

  it.each([
    ['renamed', rename('top', 'head')],
    ['swapped with another', swapNames],
  ])('stays in its slot of a component inside another when that slot is %s', (_what, change) => {
    const view = written(body('<doop-use component="Shell"></doop-use>'))
    const stored = restingHtml(view, defs)
    const put = { header: 'Shell top', div: 'Body' }
    expect(shown(read(stored))).toEqual(put)
    edit(PANEL, change)
    expect(shown(read(stored)), 'read').toEqual(put)
    expect(shown(written(view, view)), 'an open page').toEqual(put)
    expect(shown(written(body('<doop-use component="Shell"></doop-use>'))), 'a new instance').toEqual(put)
    const main = mains[SHELL]!
    expect(shown(prepareFrameHtml(store, `main-${SHELL}`, main, 'Ada', main).html), 'its main').toEqual(put)
  })
})

describe('content stored before slots were named by key', () => {
  it('goes by its name, and by its key once stored again', () => {
    const view = written(body(FILLED))
    const stored = withoutSlotKeys(restingHtml(view, defs))
    expect(stored).not.toBe(restingHtml(view, defs))
    expect(read(stored)).toBe(view)
    expect(restingHtml(read(stored), defs)).toBe(restingHtml(view, defs))
  })

  it('in a template is the same content: no revision, and nothing of it an override', () => {
    const shell = defs.find((def) => def.id === SHELL)!
    const old = { ...shell, template: withoutSlotKeys(shell.template) }
    expect(old.template).not.toBe(shell.template)
    store.saveComponent(old)
    written(mains[SHELL]!)
    expect(prepareFrameHtml(store, `main-${SHELL}`, mains[SHELL]!, 'Ada', mains[SHELL]).changed).toEqual([])
    const stored = restingHtml(written(body('<doop-use component="Shell"></doop-use>')), defs)
    expect(stored).toMatch(/<doop-use component="cshell0001" id="\w+"><\/doop-use>/)
  })
})

describe('people and agents write a slot by its name', () => {
  it('and read no key in a frame, at any depth', () => {
    const inner = FILLED.replace('My top', 'Inner top')
    const view = written(body(FILLED.replace('<i>My body</i>', inner) + '<doop-use component="Shell"></doop-use>'))
    const agents = compactDocument(
      view,
      contextOfDefs(() => defs),
    )
    expect(agents).toContain('Inner top')
    expect(agents).toContain('Shell top')
    expect(agents).not.toContain('data-doop-slot-key')
    expect(written(agents, view)).toBe(view)
  })

  it('and move content of a stored template by changing the name beside its key', () => {
    const { template } = defs.find((def) => def.id === SHELL)!
    const [, key] = /slot="top" data-doop-slot-key="([^"]*)"/.exec(template)!
    expect(slotsAsEdited(template.replace('<main', '<main class="wide"'), template)).toContain(key)
    expect(slotsAsEdited(template.replace('slot="top"', 'slot="body"'), template)).toBe(
      withoutSlotKeys(template).replace('slot="top"', 'slot="body"'),
    )
  })
})

describe('two stored texts', () => {
  const fill = (name: string, key?: string) =>
    `<template slot="${name}"${key ? ` data-doop-slot-key="${key}"` : ''}>x</template>`
  it.each([
    ['one without the key', fill('top', 'abcd'), fill('top'), true],
    ['the slot renamed', fill('top', 'abcd'), fill('head', 'abcd'), true],
    ['another slot of that name', fill('top', 'abcd'), fill('top', 'wxyz'), false],
    ['another name and no key', fill('top', 'abcd'), fill('head'), false],
    ['other content', fill('top', 'abcd'), fill('top').replace('x', 'y'), false],
    ['a slot less', fill('top', 'abcd') + fill('body', 'efgh'), fill('top'), false],
  ])('with %s', (_what, a, b, same) => {
    expect(sameStored(a, b)).toBe(same)
    expect(sameStored(b, a)).toBe(same)
    /* and as an overrides attribute holds it, two deep */
    const inside = (html: string) => {
      const holding = (slot: string) =>
        `<doop-use component="c" overrides="${escapeAttr(JSON.stringify({ p: { slot } }))}"></doop-use>`
      return holding(holding(html))
    }
    expect(inside(a)).toContain('&amp;quot;')
    expect(sameStored(inside(a), inside(b))).toBe(same)
    expect(withoutSlotKeys(inside(fill('top', 'abcd')))).toBe(inside(fill('top')))
  })
})

describe('a slot key that is content', () => {
  const tag = '<template slot="top" data-doop-slot-key="demo">'
  const shownTag = tag.replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  it.each([
    ['an attribute in a text', '<code> data-doop-slot-key="demo"</code>'],
    ['a tag in a text', `<code>${shownTag}</code>`],
    ['a script', `<script>const html = '${tag}'</script>`],
    ['a comment', `<!-- ${tag} -->`],
    ['another attribute', `<i title="${escapeAttr(tag)}"></i>`],
  ])('is left as it is in %s', (_what, content) => {
    expect(withoutSlotKeys(content)).toBe(content)
    expect(slotsAsEdited(content, '')).toBe(content)
    expect(sameMarkup(content, content.replace('demo', 'other'))).toBe(false)
  })

  it('is left as it is in the overrides of an instance, beside one that is not', () => {
    const holding = (slot: string) =>
      `<doop-use component="c" overrides="${escapeAttr(JSON.stringify({ p: { slot } }))}"></doop-use>`
    const content = `<code>${shownTag}</code><i title="${escapeAttr(tag)}"></i><script>'${tag}'</script>`
    expect(withoutSlotKeys(holding(content))).toBe(holding(content))
    const use = (fill: string) => holding(`${content}<doop-use component="d">${fill}x</template></doop-use>`)
    expect(withoutSlotKeys(use(tag))).toBe(use('<template slot="top">'))
  })

  it('is what an agent reads, and saves back', () => {
    const text = `<code> data-doop-slot-key="demo" ${shownTag}</code>`
    const view = written(body(FILLED.replace('<i>My body</i>', text)))
    const agents = compactDocument(
      view,
      contextOfDefs(() => defs),
    )
    expect(agents).toContain(text)
    expect(written(agents, view)).toBe(view)
  })
})
