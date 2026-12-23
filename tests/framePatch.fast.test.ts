import { describe, expect, it } from 'vitest'
import { agentFrame, describeInstance } from '../shared/agentFrame.ts'
import { compactDocument, contextOfDefs, findMarked } from '../shared/componentEngine.ts'
import type { DesignToken } from '../shared/designTokens.ts'
import { withIdStream } from '../shared/elementId.ts'
import { withCanvasSupplies, type CanvasSupplies } from '../shared/frameCommands.ts'
import { sourceOf } from '../shared/frameCompose.ts'
import { restingMap } from '../shared/frameLift.ts'
import { mixedDocument, type FrameMap } from '../shared/frameMap.ts'
import { prepareFramePatch } from '../shared/framePatch.ts'
import { prepareFrameDocument } from '../shared/framePipeline.ts'
import { restingHtml } from '../shared/frameRest.ts'
import { wakingHtml } from '../shared/frameWake.ts'
import {
  BREAKS,
  DOCUMENTS,
  EDITS,
  define,
  defs,
  insertAt,
  numbers,
  positions,
  prepared,
  store,
} from './editedFrames.ts'

/* A write prepared from what it changes has to answer what preparing all of it does. */

const token = (name: string, value: string, type: DesignToken['type'] = 'color'): DesignToken => ({
  name,
  value,
  type,
  order: 0,
  updatedAt: 1,
  updatedBy: 'Ada',
})

/* a token and two fonts that only a component names: in its markup and in its stylesheet */
define(
  'cbadge0001',
  'Badge',
  `<span class="badge" style="color:var(--accent);font-family:'Acme Sans'"><b data-doop-prop="label">New</b></span>`,
)

const supplies: CanvasSupplies = {
  tokens: [token('--accent', '#0177d3'), token('--unused', '#ffffff')],
  themes: [],
  fonts: [
    {
      id: 'font1',
      family: 'Acme Sans',
      weight: '400',
      style: 'normal',
      url: '/a/acme.woff2',
      format: 'woff2',
      fileName: 'acme.woff2',
      size: 1,
      createdAt: 1,
    },
  ],
}
const finish = (html: string) => withCanvasSupplies(html, supplies)

/* the frame and what is written to it draw their ids from streams of their own: from one, a new
   instance would get the id of an old one, which is for the whole pass to settle */
const whole = (incoming: string, prior = '') =>
  withIdStream(prior ? 'write' : 'frame', () => prepareFrameDocument(store, 'frame', incoming, 'Ada', prior, finish))
const patched = (incoming: string, map: FrameMap) =>
  withIdStream('write', () => prepareFramePatch(store, 'frame', incoming, 'Ada', map, finish))

const documents = {
  ...DOCUMENTS,
  supplied: DOCUMENTS.icons.replace(
    '<p>',
    '<doop-use component="Badge"></doop-use><doop-use component="Badge" label="Old"></doop-use><p>',
  ),
}

const rendered = (source: string) => wakingHtml(source, defs, 'frame')

/** The patch where it answers: what it left to the whole pass is counted. `spelled`: the source
 *  is the whole conversion's to the letter. In a broken document that leaves some instances
 *  written out, and it has to render as that does. */
function expectSame(incoming: string, map: FrameMap, where: string, spelled = true) {
  const expected = whole(incoming, map.view)
  const got = patched(incoming, map)
  if (!got) return { next: expected, answered: false }
  expect(got.html, where).toBe(expected.html)
  expect(got.issues, where).toEqual(expected.issues)
  if (got.map) {
    expect(got.map.view, where).toBe(expected.html)
    const resting = restingHtml(expected.html, defs)
    if (spelled) expect(got.map.source, where).toBe(resting)
    else expect(rendered(got.map.source), where).toBe(rendered(resting))
  }
  return { next: expected, answered: true }
}

/* the ways HTML has of writing one attribute */
const SPELLINGS: [string, (name: string, value: string) => string][] = [
  ['with double quotes', (name, value) => `${name}="${value}"`],
  ['with single quotes', (name, value) => `${name}='${value}'`],
  ['with no quotes', (name, value) => `${name}=${value}`],
  ['with spaces', (name, value) => `${name} = "${value}"`],
  ['in capitals', (name, value) => `${name.toUpperCase()}="${value}"`],
]

describe.each(Object.entries(documents))('a write of a frame of %s', (_name, source) => {
  const { html: view } = whole(source)

  it.each(Object.entries(EDITS))('is prepared from %s as from the whole document', (_edit, change) => {
    let answered = 0
    for (let seed = 1; seed <= 40; seed++) {
      const pick = numbers(seed)
      let map = restingMap(view, defs).map!
      for (let step = 0; step < 3; step++) {
        const result = expectSame(change(map.view, pick), map, `seed ${seed}, step ${step}`)
        answered += Number(result.answered)
        map = restingMap(result.next.html, defs).map!
        if (!map) break
      }
    }
    expect(answered).toBeGreaterThan(0)
  })

  it.each(Object.entries(EDITS))('is prepared from %s sent with references', (_edit, change) => {
    const map = restingMap(view, defs).map!
    for (let seed = 1; seed <= 40; seed++) {
      const mixed = mixedDocument(map, change(view, numbers(seed)))
      if (mixed) expectSame(mixed.html, map, `seed ${seed}`)
    }
  })

  it.each(Object.entries(EDITS))('is prepared from %s in the form agents read', (_edit, change) => {
    const map = restingMap(view, defs).map!
    const ctx = contextOfDefs(() => defs)
    const agent = agentFrame(map, ctx)!
    let answered = 0
    for (let seed = 1; seed <= 40; seed++) {
      const incoming = compactDocument(change(view, numbers(seed)), ctx)
      const got = withIdStream('write', () =>
        prepareFramePatch(store, 'frame', incoming, 'Ada', map, finish, { forms: () => [agent] }),
      )
      if (!got) continue
      answered++
      const expected = whole(incoming, view)
      expect(got.html, `seed ${seed}`).toBe(expected.html)
      expect(got.issues, `seed ${seed}`).toEqual(expected.issues)
      if (got.map) expect(got.map.source, `seed ${seed}`).toBe(restingHtml(expected.html, defs))
    }
    expect(answered).toBeGreaterThan(20)
  })

  it('reads to an agent as the whole view does, instance by instance', () => {
    const ctx = contextOfDefs(() => defs)
    for (const change of Object.values(EDITS)) {
      for (let seed = 1; seed <= 10; seed++) {
        const { html } = whole(change(view, numbers(seed)), view)
        const agent = agentFrame(restingMap(html, defs).map!, ctx)!
        expect(agent.html).toBe(sourceOf(compactDocument(html, ctx), defs))
        expect(agent.instances).toEqual(
          findMarked(html, 'data-doop-instance').map(({ el }) => describeInstance(el, ctx)),
        )
        for (const [at, [start, end]] of agent.places.entries())
          expect(agent.html.slice(start, end)).toContain(`id="${agent.instances[at]!.instance_id}"`)
      }
    }
  })

  it.each(BREAKS)('is never misread with %j written into it', (text) => {
    const map = restingMap(view, defs).map!
    for (const at of positions(view, /(?<=>)/g).filter((_at, n) => n % 5 === 0))
      expectSame(insertAt(view, at, text), map, `at ${at}`, false)
  })

  it.each(SPELLINGS)('leaves a main written %s to the whole pass', (_how, spelled) => {
    const map = restingMap(view, defs).map!
    const main = `<div ${spelled('data-doop-component', 'cbutton001')}>New main</div>`
    const incoming = view.replace('</body>', `${main}</body>`)
    expect(mixedDocument(map, incoming)?.kept.length).toBeGreaterThan(0)
    expect(patched(incoming, map)).toBeUndefined()
    /* which registers it: the definition is another from here on */
    const before = [...defs]
    try {
      expect(whole(incoming, view).changed.map((def) => def.id)).toEqual(['cbutton001'])
    } finally {
      defs.splice(0, defs.length, ...before)
    }
  })

  it.each(SPELLINGS)('reads an instance and a reference written %s as the whole pass does', (_how, spelled) => {
    const map = restingMap(view, defs).map!
    const [use] = prepared('<body><doop-use component="Button" label="Copy"></doop-use></body>').match(
      /<button[^]*<\/button>/,
    )!
    const written = [
      use.replaceAll(/(data-doop-(?:instance|rev|id|part))="([^"]*)"/g, (_all, name, value) => spelled(name, value)),
      `<doop-use ${spelled('component', 'Button')} ${spelled('label', 'New')}></doop-use>`,
      `<DOOP-USE ${spelled('component', 'Icon')}></DOOP-USE>`,
      `<i ${spelled('data-doop-lost-use', 'x')}></i>`,
    ]
    for (const text of written)
      for (const at of ['<body>', '</body>'])
        expectSame(insertAt(view, view.indexOf(at) + (at === '<body>' ? at.length : 0), text), map, `${text} at ${at}`)
  })
})
