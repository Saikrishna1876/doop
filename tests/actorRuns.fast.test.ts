import { describe, expect, it } from 'vitest'
import {
  capturingFrames,
  deleteFrameRow,
  deleteStreamRow,
  frameRowOf,
  insertFrameRow,
  restoreRows,
  snapshotRows,
  streamRow,
  updateFrameRow,
  writeStreamRow,
  type SqlDatabase,
} from '../actors/actor-db/rows.ts'
import type { DryRunAnswer, RunResult } from '../actors/actor.ts'
import {
  effectsOf,
  noteActivity,
  slimRun,
  unsayActivity,
  withRunEffects,
  type Versioning,
} from '../actors/actorRuns.ts'
import { ActorStreamStore } from '../actors/actorStreamStore.ts'
import type { FrameFields } from '../shared/frameFields.ts'
import { runStreamCommand, type StreamCommand } from '../shared/streamCommands.ts'
import { actorDatabase, sqliteUnavailable } from './actorSqlite.ts'

/* What a command committed in a canvas actor leaves for the server to file (actors/actorRuns.ts,
   `CanvasActor.run`): the frames it created, changed and deleted against their rows before it,
   the HTML it replaced while one answer has room, the frames whose design changed, and the
   activity lines its code said. In process, on Node's SQLite with the actor's tables;
   tests/actorRun.test.ts runs `run` itself in the local actor runtime. */

if (sqliteUnavailable) console.warn(`[skipped] ${sqliteUnavailable}`)

const fields = (id: string, extra: Partial<FrameFields> = {}): FrameFields => ({
  id,
  canvasId: 'c',
  name: id,
  x: 0,
  y: 0,
  width: 400,
  height: 300,
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Ada',
  ...extra,
})

function seeded(): SqlDatabase {
  const db = actorDatabase()
  insertFrameRow(db, { ...frameRowOf(fields('kept')), html: '<p>kept</p>' })
  insertFrameRow(db, {
    ...frameRowOf(
      fields('signed', {
        approval: {
          status: 'ready_for_dev',
          approvedBy: 'Ada',
          approvedByUserId: 'u',
          approvedAt: 1,
          approvedFrameUpdatedAt: 1,
        },
      }),
    ),
    html: '<p>old</p>',
  })
  insertFrameRow(db, { ...frameRowOf(fields('renamed')), html: '<p>same</p>' })
  insertFrameRow(db, { ...frameRowOf(fields('gone', { hidden: true })), html: '<p>gone</p>' })
  return db
}

const ok = { ok: true, revision: 2 } as unknown as DryRunAnswer
const write = { kind: 'write' } as const
const closing = (frameId: string): Versioning => ({ kind: 'stream-close', frameId })

const doop = { name: 'Doop', kind: 'agent' as const, color: '#000' }
const SETTINGS = { leanFrames: true, compactFrames: false, fonts: [], pages: ['p'] }

/** A stream open into a frame, as its row keeps it. */
function openStream(db: SqlDatabase, frameId: string, base: string, lastActivity = 1) {
  writeStreamRow(db, { frameId, actor: doop, escaped: false, lastActivity, base, tail: '', issues: [], renames: [] })
}

/** A stream command run for real over the actor's rows (actors/actorStreamStore.ts), with what it
 *  leaves to file, versioned as `CanvasActor.run` versions it. */
function runStream(
  db: SqlDatabase,
  command: StreamCommand,
  settings: ConstructorParameters<typeof ActorStreamStore>[2] = SETTINGS,
  atRest?: (html: string) => string,
) {
  const versioning: Versioning =
    command.type === 'append-frame-html' && !command.done ? { kind: 'stream-chunk' } : closing(command.frameId)
  return withRunEffects(
    db,
    versioning,
    () => {
      const outcome = runStreamCommand(new ActorStreamStore(db, 'c', settings), command)
      return { ok: outcome.ok, revision: 2, ...(outcome.ok ? { applied: outcome.applied } : {}) } as DryRunAnswer
    },
    atRest,
  )
}

describe.skipIf(!!sqliteUnavailable)('what a committed command leaves to file', () => {
  it('lists each frame created, changed or deleted against its row before, and the HTML replaced', () => {
    const db = seeded()
    const { answer, effects } = withRunEffects(db, write, () => {
      updateFrameRow(db, { ...frameRowOf(fields('signed', { updatedAt: 2 })), html: '<p>new</p>' })
      /* written twice: what it replaced is its first state */
      updateFrameRow(db, { ...frameRowOf(fields('signed', { updatedAt: 3 })), html: '<p>newer</p>' })
      updateFrameRow(db, frameRowOf(fields('renamed', { name: 'Renamed', updatedAt: 2 })))
      deleteFrameRow(db, 'gone')
      insertFrameRow(db, { ...frameRowOf(fields('made', { updatedAt: 2 })), html: '<p>made</p>' })
      /* written and put back as it was: nothing to file */
      updateFrameRow(db, { ...frameRowOf(fields('kept')), html: '<p>kept</p>' })
      noteActivity(db, 'created component “Card”')
      return ok
    })
    expect(answer).toBe(ok)
    expect(effects.frames).toEqual([
      {
        id: 'signed',
        change: 'updated',
        before: expect.objectContaining({
          id: 'signed',
          updatedAt: 1,
          approval: expect.objectContaining({ status: 'ready_for_dev' }),
        }),
        after: expect.objectContaining({ id: 'signed', updatedAt: 3 }),
        htmlChanged: true,
        replacedLength: '<p>old</p>'.length,
        replaced: '<p>old</p>',
      },
      {
        id: 'renamed',
        change: 'updated',
        before: expect.objectContaining({ name: 'renamed' }),
        after: expect.objectContaining({ name: 'Renamed' }),
        htmlChanged: false,
      },
      {
        id: 'gone',
        change: 'deleted',
        before: expect.objectContaining({ id: 'gone', hidden: true }),
        htmlChanged: false,
      },
      /* a frame made: its HTML is new, to be read */
      { id: 'made', change: 'created', after: expect.objectContaining({ id: 'made' }), htmlChanged: true },
    ])
    for (const effect of effects.frames) {
      expect(effect.before ?? {}).not.toHaveProperty('html')
      expect(effect.after ?? {}).not.toHaveProperty('html')
    }
    expect(effects.designChanged).toEqual(['signed'])
    expect(effects.activity).toEqual(['created component “Card”'])
    expect(effects.replacedLeftOut).toBe(false)
  })

  it('keeps earlier HTML only while the room lasts, and still knows which HTML changed', () => {
    const db = seeded()
    const { capture } = capturingFrames(db, { room: 5 }, () => {
      updateFrameRow(db, frameRowOf(fields('kept', { width: 800, updatedAt: 2 })))
      updateFrameRow(db, { ...frameRowOf(fields('renamed', { updatedAt: 2 })), html: '<p>changed</p>' })
    })
    /* no HTML kept: the room was smaller than either document */
    expect([...capture.prior.values()].every((prior) => prior && prior.html === undefined)).toBe(true)
    expect(capture.prior.get('renamed')).toMatchObject({ htmlLength: '<p>same</p>'.length })
    const effects = effectsOf(db, capture, [], 1_000_000)
    expect(effects.designChanged).toEqual(['kept', 'renamed'])
    const renamed = effects.frames.find((frame) => frame.id === 'renamed')!
    expect(renamed).toMatchObject({ htmlChanged: true, replacedLength: '<p>same</p>'.length })
    expect(renamed).not.toHaveProperty('replaced')
    expect(effects.frames.find((frame) => frame.id === 'kept')).toMatchObject({ htmlChanged: false })
    expect(effects.replacedLeftOut).toBe(true)
  })

  it('counts the answer itself against the room for what was replaced', () => {
    const db = seeded()
    const capture = capturingFrames(db, { room: 1_000_000 }, () =>
      updateFrameRow(db, { ...frameRowOf(fields('signed', { updatedAt: 2 })), html: '<p>new</p>' }),
    ).capture
    /* room for the effect, not for its document */
    const effects = effectsOf(db, capture, [], 300)
    expect(effects.frames[0]).not.toHaveProperty('replaced')
    expect(effects.replacedLeftOut).toBe(true)
  })

  it('files no version for a stream chunk, and the stream’s base at its close', () => {
    const db = seeded()
    openStream(db, 'kept', '<p>before the stream</p>')
    const chunk = withRunEffects(db, { kind: 'stream-chunk' }, () => {
      updateFrameRow(db, { ...frameRowOf(fields('kept', { updatedAt: 2 })), html: '<p>kept</p><h1>' })
      return ok
    })
    expect(chunk.effects.frames[0]).toMatchObject({ htmlChanged: true })
    expect(chunk.effects.frames[0]).not.toHaveProperty('replaced')
    expect(chunk.effects.frames[0]).not.toHaveProperty('replacedLength')
    const close = withRunEffects(db, closing('kept'), () => {
      updateFrameRow(db, { ...frameRowOf(fields('kept', { updatedAt: 3 })), html: '<p>kept</p><h1>Done</h1>' })
      deleteStreamRow(db, 'kept')
      return ok
    })
    expect(close.effects.frames[0]).toMatchObject({
      replaced: '<p>before the stream</p>',
      replacedLength: '<p>before the stream</p>'.length,
    })
  })

  it('files the base of a stream closed by an empty done chunk', () => {
    const db = seeded()
    openStream(db, 'kept', '<p>before the stream</p>')
    const { effects } = runStream(db, {
      type: 'append-frame-html',
      frameId: 'kept',
      chunk: '',
      actor: doop,
      done: true,
    })
    expect(streamRow(db, 'kept')).toBeUndefined()
    expect(effects.frames).toEqual([
      expect.objectContaining({ id: 'kept', change: 'updated', replaced: '<p>before the stream</p>' }),
    ])
  })

  it('files the base of a stream closed by `close-stream`, and of one settled with nothing to change', () => {
    for (const type of ['close-stream', 'settle-stream'] as const) {
      const db = seeded()
      openStream(db, 'kept', '<p>before the stream</p>')
      const { effects } = runStream(db, { type, frameId: 'kept', lastActivity: 1 })
      expect(streamRow(db, 'kept')).toBeUndefined()
      expect(effects.frames).toEqual([
        expect.objectContaining({ id: 'kept', htmlChanged: false, replaced: '<p>before the stream</p>' }),
      ])
      expect(effects.designChanged).toEqual([])
    }
  })

  it('files nothing for a close of a stream that is not the idle one', () => {
    const db = seeded()
    openStream(db, 'kept', '<p>before the stream</p>', 2)
    const { effects } = runStream(db, { type: 'close-stream', frameId: 'kept', lastActivity: 1 })
    expect(streamRow(db, 'kept')).toBeDefined()
    expect(effects.frames).toEqual([])
  })

  it('files the base the server carried, in the command or in the settings', () => {
    const carried = {
      actor: doop,
      escaped: false,
      lastActivity: 1,
      base: '<p>the server’s base</p>',
      tail: '',
      issues: [],
      renames: [],
    }
    const inCommand = seeded()
    openStream(inCommand, 'kept', '<p>the actor’s base</p>')
    const command = runStream(inCommand, { type: 'close-stream', frameId: 'kept', lastActivity: 1, stream: carried })
    expect(command.effects.frames[0]).toMatchObject({ replaced: '<p>the server’s base</p>' })
    const inSettings = seeded()
    const settings = { ...SETTINGS, streams: [{ frameId: 'kept', ...carried }] }
    const viaSettings = runStream(inSettings, { type: 'close-stream', frameId: 'kept', lastActivity: 1 }, settings)
    expect(viaSettings.effects.frames[0]).toMatchObject({ replaced: '<p>the server’s base</p>' })
  })

  it('files the HTML a stream started and finished in one call replaced, not an older stream’s base', () => {
    const db = seeded()
    openStream(db, 'kept', '<p>an older stream’s base</p>')
    const { effects } = runStream(db, {
      type: 'append-frame-html',
      frameId: 'kept',
      chunk: '<h1>New</h1>',
      actor: doop,
      start: true,
      done: true,
    })
    expect(effects.frames[0]).toMatchObject({ id: 'kept', htmlChanged: true, replaced: '<p>kept</p>' })
  })

  it('files a stream’s base in the form a frame is stored in', () => {
    const db = seeded()
    openStream(db, 'kept', '<p>before the stream</p>')
    const atRest = (html: string) => `<!--at rest-->${html}`
    const { effects } = runStream(db, { type: 'close-stream', frameId: 'kept', lastActivity: 1 }, SETTINGS, atRest)
    expect(effects.frames[0]).toMatchObject({
      replaced: '<!--at rest--><p>before the stream</p>',
      replacedLength: '<!--at rest--><p>before the stream</p>'.length,
    })
  })

  it('counts HTML put back as unchanged: by a part of the command undone, or written back, kept or not', () => {
    for (const room of [1_000_000, 0]) {
      const db = seeded()
      const { capture } = capturingFrames(db, { room }, () => {
        const before = snapshotRows(db, 'frame', 'signed')
        updateFrameRow(db, { ...frameRowOf(fields('signed', { updatedAt: 2 })), html: '<p>undone</p>' })
        restoreRows(db, before)
        updateFrameRow(db, { ...frameRowOf(fields('renamed', { updatedAt: 2 })), html: '<p>changed</p>' })
        updateFrameRow(db, { ...frameRowOf(fields('renamed', { updatedAt: 2 })), html: '<p>same</p>' })
      })
      expect(capture.htmlDiffers.get('signed')).toBe(false)
      expect(capture.htmlDiffers.get('renamed')).toBe(false)
      const effects = effectsOf(db, capture, [], 1_000_000)
      expect(effects.frames.find((frame) => frame.id === 'signed')).toBeUndefined()
      expect(effects.frames.find((frame) => frame.id === 'renamed')).toMatchObject({ htmlChanged: false })
      expect(effects.designChanged).toEqual([])
    }
  })

  it('keeps no HTML for a command that writes only fields, or deletes', () => {
    const db = seeded()
    const { capture } = capturingFrames(db, { room: 1_000_000 }, () => {
      updateFrameRow(db, frameRowOf(fields('kept', { name: 'Kept', updatedAt: 2 })))
      deleteFrameRow(db, 'gone')
    })
    expect(capture.prior.get('kept')).toMatchObject({ htmlLength: '<p>kept</p>'.length })
    expect(capture.prior.get('kept')).not.toHaveProperty('html')
    expect(capture.prior.get('gone')).not.toHaveProperty('html')
    expect(capture.room).toBe(1_000_000)
  })

  it('carries two replaced documents when the room holds both, each counted once', () => {
    const db = seeded()
    const big = (text: string) => `<p>${text.repeat(1000)}</p>`
    insertFrameRow(db, { ...frameRowOf(fields('one')), html: big('a') })
    insertFrameRow(db, { ...frameRowOf(fields('two')), html: big('b') })
    const capture = capturingFrames(db, { room: 1_000_000 }, () => {
      updateFrameRow(db, { ...frameRowOf(fields('one', { updatedAt: 2 })), html: '<p>1</p>' })
      updateFrameRow(db, { ...frameRowOf(fields('two', { updatedAt: 2 })), html: '<p>2</p>' })
    }).capture
    const documents = big('a').length + big('b').length
    const effects = effectsOf(db, capture, [], documents + 1_000)
    expect(effects.frames.map((frame) => frame.replaced)).toEqual([big('a'), big('b')])
    expect(effects.replacedLeftOut).toBe(false)
  })

  it('keeps no documents of a committed run under its request id, a library carry’s included', () => {
    const restyled = { frame: { id: 'kept' }, htmlLength: 4, storedLength: 4, html: '<p/>', stored: '<p/>' }
    const run = {
      revision: 2,
      committed: true,
      answer: {
        ok: true,
        revision: 2,
        html: '<p/>',
        stored: '<p/>',
        saved: [{}],
        frames: [{ id: 'kept', html: '<p/>', stored: '<p/>' }],
        replaced: { width: 1, height: 1, htmlLength: 4, html: '<p/>' },
        library: { adopted: [], carried: [], restyled: [restyled] },
        tooLarge: false,
      },
      effects: {
        frames: [{ id: 'kept', change: 'updated', htmlChanged: true, replacedLength: 4, replaced: '<p/>' }],
        designChanged: ['kept'],
        activity: [],
        replacedLeftOut: false,
      },
    } as unknown as Extract<RunResult, { committed: true }>
    const slim = slimRun(run)
    expect(JSON.stringify(slim)).not.toContain('<p/>')
    expect(slim.answer).toMatchObject({
      tooLarge: true,
      library: { restyled: [{ frame: { id: 'kept' }, htmlLength: 4, storedLength: 4 }] },
    })
    expect(slim.effects.replacedLeftOut).toBe(true)
  })

  it('files nothing for an answer that commits nothing, and hears nothing outside a run', () => {
    const db = seeded()
    noteActivity(db, 'unheard')
    const refused = { ok: false, revision: 1, refusal: { kind: 'missing' } } as DryRunAnswer
    const { effects } = withRunEffects(db, write, () => {
      updateFrameRow(db, { ...frameRowOf(fields('kept', { updatedAt: 2 })), html: '<p>x</p>' })
      noteActivity(db, 'said')
      return refused
    })
    expect(effects).toEqual({ frames: [], designChanged: [], activity: [], replacedLeftOut: false })
  })

  it('takes back a line said by a part of the command that was undone', () => {
    const db = seeded()
    const { effects } = withRunEffects(db, write, () => {
      noteActivity(db, 'kept line')
      noteActivity(db, 'undone line')
      unsayActivity(db)
      return ok
    })
    expect(effects.activity).toEqual(['kept line'])
  })
})
