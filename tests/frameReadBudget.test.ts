import { parse as parse5Parse, parseFragment as parse5ParseFragment } from 'parse5'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  contextOfDefs,
  forgetKeptTemplates,
  placeholdUses,
  rootFragment,
  setEngineParsers,
} from '../shared/componentEngine.ts'
import { propertyEditSource } from '../shared/componentConversion.ts'
import type { SourceHtml } from '../shared/frameHtml.ts'
import { findComponent, type ComponentDef } from '../shared/components.ts'
import { UnreadableFrameError, readStored, type WakeNotice } from '../shared/frameWake.ts'
import { StorageError } from '../actors/actor-db/rows.ts'
import { ActorDefinitions } from '../actors/actorDefinitions.ts'
import { ActorWriteStore, OtherFrameBudgetError } from '../actors/actorWriteStore.ts'
import { actorDatabase, sqliteUnavailable, watched } from './actorSqlite.ts'
import {
  MAX_BUDGET_MB,
  MAX_BUDGET_MS,
  PARSE_BUDGET_MB,
  PARSE_BUDGET_MS,
  PARSE_LIMITS,
  ParseBudgetError,
  parseBudget,
  parseLimits,
  type ParseLimits,
} from '../shared/parseBudget.ts'

/* How a canvas actor reads one stored frame (actors/actor.ts renders with `readStored` on a
   parse budget of its own): the engine here is the shared one alone, parsing through one
   budget as an actor's does, with nothing of the server loaded. */

const def = {
  id: 'cbadge0000',
  name: 'Badge',
  description: '',
  template: `<span class="badge"><b class="badge-label">${'New and improved. '.repeat(20)}</b></span>`,
  css: '',
  rawCss: '',
  head: [],
  props: [],
  slots: [],
  rev: 1,
  mainFrameId: null,
  history: [],
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Ada',
} satisfies ComponentDef
const STORED = '<main><doop-use component="cbadge0000" id="abc123"></doop-use><p>Beside it</p></main>'
const UNKNOWN = '<main><doop-use component="cgone00000" id="def456"></doop-use></main>'

const budget = parseBudget()
setEngineParsers(budget.parsers)

function reading(limits: ParseLimits) {
  /* a template parsed by a test before this one would not be parsed again */
  forgetKeptTemplates()
  const notices: WakeNotice[] = []
  const read = (stored: string) =>
    readStored(stored, [def], 'test', { budget, limits, notify: (_where, notice) => notices.push(notice) })
  return { read, notices }
}

afterEach(() => vi.restoreAllMocks())

describe('a stored frame read on a parse budget', () => {
  it('recovers 84 expanded instances within a single large document parse', () => {
    const large = { ...def, template: '<b data-doop-part="root">' + 'x'.repeat(16384) + '</b>' }
    const source = Array.from(
      { length: 84 },
      (_, n) => '<doop-use component="cbadge0000" id="' + String(n).padStart(6, '0') + '"></doop-use>',
    ).join('')
    const { html } = readStored(source, [large], 'test', { budget, limits: PARSE_LIMITS })
    expect(html.length).toBeGreaterThan(1_000_000)
    forgetKeptTemplates()
    const recovered = budget.run(() => propertyEditSource('test', String(html) as SourceHtml, [large]), {
      maxChars: html.length + 128 * 1024,
      maxMs: 0,
    })
    expect(recovered).toBe(source)
  })

  it('renders within the server’s limits', () => {
    const { read, notices } = reading(PARSE_LIMITS)
    const { html, failure } = read(STORED)
    expect(failure).toBeUndefined()
    expect(html).toContain('class="badge"')
    expect(html).not.toContain('<doop-use')
    expect(notices).toEqual([])
  })

  it('reads a frame that needs more parsed than it may have as placeholders, and says why', () => {
    const { read, notices } = reading({ maxChars: def.template.length - 1, maxMs: 0 })
    const { html, failure } = read(STORED)
    expect(failure).toBe(new ParseBudgetError('chars').message)
    expect(html).toBe(placeholdUses(STORED))
    expect(html).toContain('data-doop-lost-use')
    expect(html).toContain('Beside it')
    expect(notices.map((notice) => notice.kind)).toEqual(['failed', 'placeheld'])
  })

  it('stops a frame that spends too long in the parser the same way', () => {
    const { read } = reading({ maxChars: 0, maxMs: Number.MIN_VALUE })
    const { html, failure } = read(STORED)
    expect(failure).toBe(new ParseBudgetError('time').message)
    expect(html).toBe(placeholdUses(STORED))
  })

  it('gives each frame a budget of its own', () => {
    /* room for one frame's parses and not for two */
    const { read } = reading({ maxChars: def.template.length + STORED.length, maxMs: 0 })
    for (let frame = 0; frame < 5; frame++) {
      forgetKeptTemplates()
      expect(read(STORED).failure).toBeUndefined()
    }
  })

  it('hands what it has to say to its reader and logs nothing itself', () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { read, notices } = reading(PARSE_LIMITS)
    const { html, failure, lost } = read(UNKNOWN)
    /* a reference to no component is a placeholder, not a failure, and is counted */
    expect(failure).toBeUndefined()
    expect(lost).toBe(1)
    expect(html).toContain('data-doop-lost-use')
    expect(notices).toEqual([{ kind: 'lost', id: 'cgone00000', name: 'cgone00000', why: expect.any(String) }])
    expect(logged).not.toHaveBeenCalled()
  })

  it('answers HTML with nothing to render untouched and unparsed', () => {
    const { read } = reading({ maxChars: 1, maxMs: 0 })
    expect(read('<main><p>No component here</p></main>')).toEqual({ html: '<main><p>No component here</p></main>' })
  })
})

describe('a parse budget', () => {
  const tight: ParseLimits = { maxChars: 10, maxMs: 0 }
  const parseLong = () => rootFragment(`<p>${'long '.repeat(10)}</p>`)

  it('carries nothing from a piece of work that went over into the next', () => {
    expect(() => budget.run(parseLong, tight)).toThrow(ParseBudgetError)
    /* the next piece of work, and a parse outside any, start from nothing */
    expect(() => budget.run(parseLong)).not.toThrow()
    expect(parseLong).not.toThrow()
    expect(() => budget.run(() => rootFragment('<p>ok</p>'), tight)).not.toThrow()
  })

  it('charges work run inside other work to that work', () => {
    const limits: ParseLimits = { maxChars: 30, maxMs: 0 }
    const twice = () => {
      budget.run(() => rootFragment('<p>eighteen chars</p>'))
      budget.run(() => rootFragment('<p>eighteen chars</p>'))
    }
    expect(() => budget.run(twice, limits)).toThrow(ParseBudgetError)
    /* apart, each fits */
    expect(() => budget.run(() => rootFragment('<p>eighteen chars</p>'), limits)).not.toThrow()
    expect(() => budget.run(() => rootFragment('<p>eighteen chars</p>'), limits)).not.toThrow()
  })

  it('runs work on a separate budget, apart from the work in progress, which goes on with what it had', () => {
    const limits: ParseLimits = { maxChars: 30, maxMs: 0 }
    const eighteen = () => rootFragment('<p>eighteen chars</p>')
    const long = () => rootFragment(`<p>${'long '.repeat(40)}</p>`)
    /* the work between is charged to neither parse around it */
    expect(() =>
      budget.run(() => {
        eighteen()
        budget.separate()(long)
      }, limits),
    ).not.toThrow()
    /* and the work around it still has only what it had */
    expect(() =>
      budget.run(() => {
        eighteen()
        budget.separate()(eighteen)
        eighteen()
      }, limits),
    ).toThrow(ParseBudgetError)
    /* it has limits of its own, and going over them leaves the work around it as it was */
    expect(() =>
      budget.run(() => {
        expect(() => budget.separate(limits)(long)).toThrow(ParseBudgetError)
        eighteen()
      }, limits),
    ).not.toThrow()
    /* and it is one budget from call to call: what the first spent, the second does not have */
    const other = budget.separate(limits)
    expect(() => other(eighteen)).not.toThrow()
    expect(() => other(eighteen)).toThrow(ParseBudgetError)
    expect(() => budget.separate(limits)(eighteen)).not.toThrow()
  })

  it('takes a caller’s limits within bounds, and the defaults for none', () => {
    expect(parseLimits()).toEqual(PARSE_LIMITS)
    expect(parseLimits({ parseMb: 8 })).toEqual({ maxChars: 8 * 1024 * 1024, maxMs: PARSE_BUDGET_MS })
    expect(parseLimits({ parseMs: 500 })).toEqual({ maxChars: PARSE_BUDGET_MB * 1024 * 1024, maxMs: 500 })
    /* the server's "no limit" (0) and anything past the most there is are that most */
    const most = { maxChars: MAX_BUDGET_MB * 1024 * 1024, maxMs: MAX_BUDGET_MS }
    expect(parseLimits({ parseMb: 0, parseMs: 0 })).toEqual(most)
    expect(parseLimits({ parseMb: 5000, parseMs: 1e9 })).toEqual(most)
    expect(parseLimits({ parseMb: MAX_BUDGET_MB, parseMs: MAX_BUDGET_MS })).toEqual(most)
    expect(parseLimits({ parseMb: 0.5 })).toEqual({ maxChars: 0.5 * 1024 * 1024, maxMs: PARSE_BUDGET_MS })
    for (const asked of [
      { parseMb: -1 },
      { parseMs: -5 },
      { parseMb: Number.NaN },
      { parseMs: Number.POSITIVE_INFINITY },
    ])
      expect(() => parseLimits(asked)).toThrow(/must be 0 or more/)
  })
})

describe('the engine’s host', () => {
  it('accepts the same parsers again and refuses another host’s', () => {
    expect(() => setEngineParsers(budget.parsers)).not.toThrow()
    expect(() => setEngineParsers(parseBudget().parsers)).toThrow(/two hosts/)
    expect(() => setEngineParsers({ parse: parse5Parse, parseFragment: parse5ParseFragment })).toThrow(/two hosts/)
    /* and the first host's still count */
    expect(() => budget.run(() => rootFragment(`<p>${'long '.repeat(10)}</p>`), { maxChars: 10, maxMs: 0 })).toThrow(
      ParseBudgetError,
    )
  })
})

describe('a component looked up by name', () => {
  const named = (id: string, createdAt: number, status?: 'deleted'): ComponentDef => ({
    ...def,
    id,
    createdAt,
    ...(status ? { status } : {}),
  })

  it('is the one not deleted, else the first made, however the definitions are listed', () => {
    const older = named('colder0000', 100, 'deleted')
    const newer = named('cnewer0000', 200, 'deleted')
    const live = named('clive00000', 300)
    for (const listed of [
      [older, newer],
      [newer, older],
    ]) {
      expect(contextOfDefs(() => listed).find('badge')).toBe(older)
      expect(contextOfDefs(() => [...listed, live]).find('Badge')).toBe(live)
      expect(contextOfDefs(() => [live, ...listed]).find('cnewer0000')).toBe(newer)
    }
  })

  it('is the first made when every definition of the name is deleted, whatever its case', () => {
    /* made in one millisecond: by id */
    const first = named('caaaaaaaaa', 100, 'deleted')
    const second = named('cbbbbbbbbb', 100, 'deleted')
    const third = named('ccccccccc0', 50, 'deleted')
    for (const listed of [
      [first, second],
      [second, first],
    ]) {
      expect(findComponent(listed, 'BADGE')).toBe(first)
      expect(findComponent(listed, ' badge ')).toBe(first)
      expect(findComponent([...listed, third], 'Badge')).toBe(third)
      expect(findComponent([third, ...listed], 'cbbbbbbbbb')).toBe(second)
    }
    expect(findComponent([first, second], 'Nothing')).toBeUndefined()
  })
})

/* The actor's stores on the actor's own kind of budget (this file's host is one), over a
   SQLite with the actor's tables. */
describe.skipIf(!!sqliteUnavailable)('a canvas actor’s stores, on a parse budget', () => {
  const SETTINGS = { leanFrames: true, compactFrames: true }
  /* Badge at its second revision, the first kept, and a frame holding a reference to it, an
     instance written out at the first revision, and plain markup enough to matter */
  const filler = '<p>Plain copy of no component.</p>'.repeat(200)
  const behind = `<span class="badge" data-doop-instance="${def.id}" data-doop-rev="1" data-doop-id="def456"><b class="badge-label">Old</b></span>`
  const STORED_BEHIND = `<main><doop-use component="${def.id}" id="abc123"></doop-use>${behind}${filler}</main>`
  function database() {
    const db = actorDatabase()
    const { history: _history, ...definition } = { ...def, rev: 2 }
    db.exec(
      'INSERT INTO components (id, rev, updatedAt, def) VALUES (?, ?, ?, ?)',
      def.id,
      2,
      1,
      JSON.stringify(definition),
    )
    const first = {
      rev: 1,
      template: '<span class="badge"><b class="badge-label">Old</b></span>',
      rawCss: '',
      head: [],
      props: [],
      savedAt: 1,
      savedBy: 'Ada',
    }
    db.exec(
      'INSERT INTO component_revisions (componentId, rev, snapshot) VALUES (?, ?, ?)',
      def.id,
      1,
      JSON.stringify(first),
    )
    db.exec(
      'INSERT INTO frames (id, canvasId, name, x, y, width, height, html, createdAt, updatedAt, updatedBy) VALUES (?, ?, ?, 0, 0, 100, 100, ?, 1, 1, ?)',
      'frame',
      'canvas',
      'frame',
      STORED_BEHIND,
      'Ada',
    )
    return db
  }
  /* room to write the reference out (its template and its own tag), and not to parse the
     whole document as bringing the written-out instance up to date has to */
  const forTheFirstStepOnly: ParseLimits = { maxChars: def.template.length + 500, maxMs: 0 }

  it('refuses a write when the budget stops the frame’s read at its second step', () => {
    forgetKeptTemplates()
    const store = new ActorWriteStore(database(), 'canvas', SETTINGS)
    expect(STORED_BEHIND.length).toBeGreaterThan(forTheFirstStepOnly.maxChars)
    /* a reader is shown that frame with the instance left as it was stored, and told */
    const read = readStored(STORED_BEHIND, store.components(), 'test', {
      budget,
      limits: forTheFirstStepOnly,
      notify: () => {},
    })
    expect(read.html).not.toContain('<doop-use')
    expect(read.html).toContain('data-doop-rev="1"')
    expect(read.failure).toBe(new ParseBudgetError('chars').message)
    /* a write is not compared with it, nor derives anything from it */
    forgetKeptTemplates()
    expect(() => budget.run(() => store.readHtml('frame'), forTheFirstStepOnly)).toThrow(ParseBudgetError)
    expect(() => budget.run(() => store.frameHtml('frame'), forTheFirstStepOnly)).toThrow(ParseBudgetError)
    /* worked out once a write: with room it is still that refusal, for this write */
    expect(() => budget.run(() => store.readHtml('frame'))).toThrow(ParseBudgetError)
    /* another write, with room, reads it brought up to date, both ways */
    const roomy = new ActorWriteStore(database(), 'canvas', SETTINGS)
    const whole = budget.run(() => roomy.readHtml('frame'))!
    expect(whole).not.toContain('data-doop-rev="1"')
    expect(budget.run(() => roomy.frameHtml('frame'))).toBe(whole)
  })

  it('reads a frame a write only looks into on a budget of its own, and says which frame when that stops it', () => {
    forgetKeptTemplates()
    const db = database()
    /* a frame that may hold Badge's main: its marker is there, beside a reference */
    db.exec(
      'UPDATE frames SET html = ? WHERE id = ?',
      `<main><b data-doop-component="${def.id}">x</b>${STORED_BEHIND}</main>`,
      'frame',
    )
    const tight: ParseLimits = { maxChars: 10, maxMs: 0 }
    /* the write's own budget is nearly spent on nothing: the other frame is not charged to it */
    const roomy = new ActorWriteStore(db, 'canvas', SETTINGS, { budget })
    expect(budget.run(() => roomy.frameHoldsMain('frame', def.id), tight)).toBe(true)
    /* the other frame's own budget stops it: the write is refused, naming that frame */
    forgetKeptTemplates()
    const stopped = new ActorWriteStore(db, 'canvas', SETTINGS, { budget, otherLimits: tight })
    const refusal = () => {
      try {
        budget.run(() => stopped.frameHoldsMain('frame', def.id))
      } catch (error) {
        return error
      }
    }
    const first = refusal()
    expect(first).toBeInstanceOf(OtherFrameBudgetError)
    expect((first as Error).message).toMatch(/frame frame, which this write had to look into/)
    /* worked out once a write: asked again, it is that refusal again */
    expect(refusal()).toBe(first)
  })

  it('renders every frame a write looks into on one budget between them', () => {
    const db = database()
    const looked = `<main><b data-doop-component="${def.id}">x</b>${STORED_BEHIND}</main>`
    db.exec('UPDATE frames SET html = ? WHERE id = ?', looked, 'frame')
    for (const id of ['second', 'third'])
      db.exec(
        'INSERT INTO frames (id, canvasId, name, x, y, width, height, html, createdAt, updatedAt, updatedBy) VALUES (?, ?, ?, 0, 0, 100, 100, ?, 1, 1, ?)',
        id,
        'canvas',
        id,
        looked,
        'Ada',
      )
    /* room for one such frame and its template, and not for two */
    const forOne: ParseLimits = { maxChars: Math.ceil(looked.length * 1.5) + def.template.length, maxMs: 0 }
    forgetKeptTemplates()
    const alone = new ActorWriteStore(db, 'canvas', SETTINGS, { budget, otherLimits: forOne })
    expect(budget.run(() => alone.frameHoldsMain('frame', def.id))).toBe(true)
    forgetKeptTemplates()
    const store = new ActorWriteStore(db, 'canvas', SETTINGS, { budget, otherLimits: forOne })
    expect(() =>
      budget.run(() => {
        store.frameHoldsMain('second', def.id)
        store.frameHoldsMain('third', def.id)
      }),
    ).toThrow(OtherFrameBudgetError)
  })

  it('never answers a write the stored text of a frame it could not read at all', () => {
    forgetKeptTemplates()
    /* both steps of the read fail, and not for the budget */
    const failing = {
      ...budget,
      run: () => {
        throw new Error('boom')
      },
    }
    const read = readStored(STORED, [def], 'frame f', { budget: failing, notify: () => {} })
    expect(read).toEqual({ html: STORED, failure: 'boom' })
    /* and says which failures a read with more room would not have: the budget's, and no other */
    forgetKeptTemplates()
    const over = readStored(STORED, [def], 'frame f', { budget, limits: { maxChars: 10, maxMs: 0 }, notify: () => {} })
    expect(over).toMatchObject({ overBudget: true, failure: new ParseBudgetError('chars').message })
    expect(read).not.toHaveProperty('overBudget')
    expect(() => readStored(STORED, [def], 'frame f', { budget: failing, notify: () => {}, strict: true })).toThrow(
      UnreadableFrameError,
    )
  })

  it('fails a read when the storage fails in the middle of it, and answers no placeholders', () => {
    forgetKeptTemplates()
    const { db, count } = watched(database(), (sql) => sql.includes('from "component_revisions"'))
    const defs = new ActorDefinitions(db).read()
    expect(count('"component_revisions"')).toBe(0)
    /* the written-out instance needs the first revision: that read fails inside the engine */
    expect(() => readStored(STORED_BEHIND, defs, 'test', { budget, notify: () => {} })).toThrow(StorageError)
    expect(count('"component_revisions"')).toBe(1)
  })
})
