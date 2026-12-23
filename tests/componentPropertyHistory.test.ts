import { createHash } from 'node:crypto'
import { PGlite } from '@electric-sql/pglite'
import { eq } from 'drizzle-orm'
import { drizzle } from 'drizzle-orm/pglite'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { insertFrameRow, rememberPropertyEdit, storedFrame } from '../actors/actor-db/rows.ts'
import { commitActorPropertyEdit } from '../actors/actorPropertyEdit.ts'
import { componentRow } from '../server/db/contentRows.ts'
import * as schema from '../server/db/schema.ts'
import { commitServerPropertyEdit } from '../server/db/writes/componentTransaction.ts'
import { escapeAttr, nestedInstanceId, slotFill } from '../shared/componentEngine.ts'
import { blankComponent } from '../shared/framePipeline.ts'
import type { SourceHtml } from '../shared/frameHtml.ts'
import { wakingHtml } from '../shared/frameWake.ts'
import { actorDatabase, openActorDatabase, sqliteUnavailable } from './actorSqlite.ts'
import { migratedPglite } from './support/pgliteSnapshot.ts'

const database = (client: PGlite) => drizzle(client, { schema })
let pg: ReturnType<typeof database>
vi.mock('../server/db/index.ts', () => ({
  get db() {
    return pg
  },
}))

const button = {
  ...blankComponent(() => 'cbutton001', { name: 'Button', by: 'Ada', now: 1 }),
  rev: 1,
  template: '<button data-doop-part="root" data-doop-prop="label">Buy</button>',
  props: [{ name: 'label', type: 'text' as const }],
}
const card = {
  ...blankComponent(() => 'ccard00001', { name: 'Card', by: 'Ada', now: 1 }),
  rev: 2,
  slots: [{ name: 'body', suggested: [] }],
  template:
    '<div data-doop-part="root"><i data-doop-slot="body" data-doop-part="body"></i><doop-use component="cbutton001" data-doop-part="buy"></doop-use><doop-use component="cgroup0001" data-doop-part="group"></doop-use></div>',
}
const link = {
  ...button,
  id: 'clink00001',
  rev: 3,
  name: 'Link',
  template: '<a data-doop-part="root" data-doop-prop="label">Follow</a>',
}
const group = {
  ...button,
  id: 'cgroup0001',
  name: 'Group',
  props: [],
  template: '<div data-doop-part="root"><doop-use component="cbutton001" data-doop-part="action"></doop-use></div>',
}
const components = [button, card, link, group]
const use = '<doop-use component="cbutton001" id="abc123"></doop-use>'
const pin = use.replace('></doop-use>', ' label="Buy"></doop-use>')
const heading = '<h1 class="title">Changed by Bob</h1>'
const ids = { canvasId: 'canvas', frameId: 'frame' }
const frame = {
  id: ids.frameId,
  canvasId: ids.canvasId,
  name: 'Page',
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Ada',
  html: pin,
}

// A saved inverse from the previous protocol remains valid after upgrade,
// even though clients can no longer submit the original operation.
function priorReceipt(requestId: string, version: number, edit: object) {
  const scope = createHash('sha256')
    .update(JSON.stringify([requestId.split(':')[0], ids.canvasId, ids.frameId, 'ada', requestId]))
    .digest('hex')
  return {
    requestId,
    digest: 'old',
    changed: true,
    version,
    expiresAt: Date.now() + 60_000,
    inverse: JSON.stringify({ scope, edit }),
  }
}

async function serverFixture() {
  pg = database(await migratedPglite())
  await pg.insert(schema.canvases).values({ id: ids.canvasId, name: 'Page', createdAt: 1, updatedAt: 1 })
  await pg.insert(schema.frames).values(frame)
  await pg.insert(schema.components).values(components.map((def) => componentRow(ids.canvasId, def)))
  const current = async () => (await pg.select().from(schema.frames))[0]!
  return {
    current,
    async seed(receipt: ReturnType<typeof priorReceipt>) {
      await pg.insert(schema.propertyEdits).values({ canvasId: ids.canvasId, ...receipt })
    },
    async reopen() {
      const snapshot = await pg.$client.dumpDataDir('none')
      await pg.$client.close()
      pg = database(new PGlite({ loadDataDir: snapshot }))
      await pg.$client.waitReady
    },
    close: () => pg.$client.close(),
    async replace(html: string, updatedAt: number) {
      await pg.update(schema.frames).set({ html, updatedAt }).where(eq(schema.frames.id, frame.id))
    },
    async send(input: unknown, principal = 'ada', fail = false) {
      const row = await current()
      const host = {
        ...ids,
        principal,
        version: row.updatedAt,
        source: row.html as SourceHtml,
        components,
        isCurrent: () => true,
      }
      return commitServerPropertyEdit(host, input, async (tx, patch) => {
        const updatedAt = patch.baseVersion + 1
        await tx.update(schema.frames).set({ html: patch.source, updatedAt }).where(eq(schema.frames.id, frame.id))
        if (fail) throw new Error('storage failed')
        return updatedAt
      })
    },
  }
}

function actorFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'doop-property-'))
  const file = join(dir, 'actor.sqlite')
  let db = actorDatabase(file)
  insertFrameRow(db, frame)
  for (const { history: _history, ...def } of components) {
    db.exec(
      'INSERT INTO components (id, rev, updatedAt, def) VALUES (?, ?, ?, ?)',
      def.id,
      def.rev,
      def.updatedAt,
      JSON.stringify(def),
    )
  }
  const replace = (html: string, version: number) => {
    db.exec('UPDATE frames SET html = ?, updatedAt = ? WHERE id = ?', html, version, frame.id)
  }
  return {
    current: async () => storedFrame(db, frame.id)!,
    replace,
    seed(receipt: ReturnType<typeof priorReceipt>) {
      rememberPropertyEdit(db, receipt)
    },
    reopen() {
      db.close()
      db = openActorDatabase(file)
    },
    close() {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    },
    send(input: unknown, principal = 'ada', fail = false) {
      const host = {
        ...db,
        async transaction<T>(work: () => Promise<T>) {
          db.exec('BEGIN')
          try {
            const result = await work()
            db.exec('COMMIT')
            return result
          } catch (error) {
            db.exec('ROLLBACK')
            throw error
          }
        },
      }
      return commitActorPropertyEdit(host, ids.canvasId, principal, input, async (patch) => {
        replace(patch.source, patch.baseVersion + 1)
        if (fail) throw new Error('storage failed')
        return patch.baseVersion + 1
      })
    },
  }
}

for (const owner of ['server', 'actor'] as const) {
  it.skipIf(owner === 'actor' && !!sqliteUnavailable)(
    owner + ' edits a saved expansion after restart without a separate normalization write',
    async () => {
      const store = owner === 'actor' ? actorFixture() : await serverFixture()
      const prefix = owner + ':' + Date.now() + ':'
      const set = {
        ...ids,
        type: 'set-component-property',
        requestId: prefix + 'set',
        baseVersion: 1,
        instanceId: 'abc123',
        componentId: button.id,
        revision: button.rev,
        property: 'label',
        expected: { kind: 'literal', value: 'Buy' },
        expectedValue: 'Buy',
        next: { kind: 'literal', value: 'Order' },
      }
      const expanded = wakingHtml(pin, components, frame.id)
      const sibling = use.replace('abc123', 'def456')
      const original = heading + expanded + sibling
      try {
        await store.replace(original, 1)
        await store.reopen()
        const noop = { ...set, requestId: prefix + 'noop', next: set.expected }
        expect(await store.send(noop)).toEqual({ kind: 'committed', version: 1, changed: false })
        expect((await store.send({ ...set, revision: 0 })).kind).toBe('conflict')
        await expect(store.send(set, 'ada', true)).rejects.toThrow('storage failed')
        expect(await store.current()).toMatchObject({ html: original, updatedAt: 1 })

        expect(await store.send(set)).toEqual({ kind: 'committed', version: 2, changed: true })
        const changed = heading + pin.replace('Buy', 'Order') + sibling
        expect(await store.current()).toMatchObject({ html: changed, updatedAt: 2 })
        await store.reopen()
        expect(await store.send(set)).toEqual({ kind: 'repeated', version: 2, changed: true })
        // A later full save can hit the same fallback before the user undoes the edit.
        await store.replace(wakingHtml(changed, components, frame.id), 3)
        const undo = {
          ...ids,
          type: 'reverse-component-property',
          requestId: prefix + 'undo',
          targetRequestId: set.requestId,
        }
        expect(await store.send(undo)).toEqual({ kind: 'committed', version: 4, changed: true })
        expect((await store.current()).html).toBe(heading + pin + sibling)
        for (const unsafe of [
          expanded + expanded,
          expanded.replace('>Buy<', '>Authored text<'),
          expanded.replace(button.id, 'missing'),
        ]) {
          await store.replace(unsafe, 5)
          expect((await store.send({ ...set, requestId: prefix + 'unsafe', baseVersion: 5 })).kind).toBe('unsupported')
          expect(await store.current()).toMatchObject({ html: unsafe, updatedAt: 5 })
        }
      } finally {
        await store.close()
      }
    },
  )
  it.skipIf(owner === 'actor' && !!sqliteUnavailable).each([false, true])(
    owner + ' restores a part edit after restart (historical receipt = %s)',
    async (historical) => {
      const store = owner === 'actor' ? actorFixture() : await serverFixture()
      const prefix = owner + ':' + Date.now() + ':'
      const set = {
        ...ids,
        type: 'set-component-part-field',
        requestId: prefix + 'set',
        baseVersion: 1,
        instanceId: 'abc123',
        componentId: button.id,
        revision: button.rev,
        part: 'root',
        field: { style: 'color' },
        expected: { kind: 'inherit' },
        expectedValue: null,
        next: { kind: 'literal', value: 'red' },
      }
      const reverse = (id: string, target: string) => ({
        ...ids,
        type: 'reverse-component-property',
        requestId: prefix + id,
        targetRequestId: prefix + target,
      })
      const styled = (style: object) =>
        pin.replace('></doop-use>', ' overrides="' + escapeAttr(JSON.stringify({ root: { style } })) + '"></doop-use>')
      try {
        if (historical) {
          await store.replace(styled({ color: 'red' }), 2)
          await store.seed(
            priorReceipt(set.requestId, 2, {
              instanceId: set.instanceId,
              componentId: button.id,
              revision: button.rev,
              part: set.part,
              field: set.field,
              expected: set.next,
              expectedValue: 'red',
              next: set.expected,
            }),
          )
          await store.reopen()
        } else {
          expect(await store.send(set)).toEqual({ kind: 'committed', version: 2, changed: true })
          expect((await store.current()).html).toBe(styled({ color: 'red' }))
          await store.reopen()
          expect(await store.send(set)).toEqual({ kind: 'repeated', version: 2, changed: true })
        }
        const undo = reverse('undo', 'set')
        await store.replace(styled({ color: 'blue' }), 3)
        expect((await store.send(undo)).kind).toBe('conflict')
        expect((await store.current()).html).toBe(styled({ color: 'blue' }))
        const both = styled({ color: 'red', padding: '1px' })
        await store.replace(both, 4)
        expect(await store.send(undo)).toEqual({ kind: 'committed', version: 5, changed: true })
        expect((await store.current()).html).toBe(styled({ padding: '1px' }))
        await store.reopen()
        expect(await store.send(reverse('redo', 'undo'))).toEqual({ kind: 'committed', version: 6, changed: true })
        expect((await store.current()).html).toBe(both)
      } finally {
        await store.close()
      }
    },
  )
  it.skipIf(owner === 'actor' && !!sqliteUnavailable).each([false, true])(
    owner + ' restores a swap after restart (historical receipt = %s)',
    async (historical) => {
      const store = owner === 'actor' ? actorFixture() : await serverFixture()
      const prefix = owner + ':' + Date.now() + ':'
      const markup = (action: object) =>
        use
          .replace(button.id, group.id)
          .replace('></doop-use>', ' overrides="' + escapeAttr(JSON.stringify({ action })) + '"></doop-use>')
      const before = markup({ use: { parts: { root: { style: { color: 'red' } } }, props: { label: '' } } })
      const after = markup({ swap: link.id, use: {} })
      const swap = {
        ...ids,
        type: 'swap-component-child',
        requestId: prefix + 'swap',
        baseVersion: 2,
        parent: { instanceId: 'abc123', componentId: group.id, revision: group.rev, part: 'action' },
        instanceId: nestedInstanceId('abc123', 'action'),
        componentId: button.id,
        revision: button.rev,
        expectedInstance: '{"parts":{"root":{"style":{"color":"red"}}},"props":{"label":""}}',
        replacement: { componentId: link.id, revision: link.rev },
      }
      const reverse = (id: string, target: string) => ({
        ...ids,
        type: 'reverse-component-property',
        requestId: prefix + id,
        targetRequestId: prefix + target,
      })
      try {
        await store.replace(before, 2)
        if (historical) {
          await store.replace(after, 3)
          await store.seed(
            priorReceipt(swap.requestId, 3, {
              instanceId: swap.instanceId,
              parent: swap.parent,
              componentId: link.id,
              revision: link.rev,
              expectedInstance: '{}',
              replacement: { componentId: button.id, revision: button.rev },
              restoreInstance: JSON.parse(swap.expectedInstance),
              revisions: [
                [button.id, button.rev],
                [link.id, link.rev],
              ],
            }),
          )
          await store.reopen()
        } else {
          expect(await store.send(swap)).toEqual({ kind: 'committed', version: 3, changed: true })
          expect((await store.current()).html).toBe(after)
          await store.reopen()
          expect(await store.send(swap)).toEqual({ kind: 'repeated', version: 3, changed: true })
        }
        const undo = reverse('undo', 'swap')
        const edited = markup({ swap: link.id, use: { props: { label: 'New' } } })
        await store.replace(edited, 4)
        expect((await store.send(undo)).kind).toBe('conflict')
        expect((await store.current()).html).toBe(edited)
        await store.replace(heading + after, 5)
        expect(await store.send(undo)).toEqual({ kind: 'committed', version: 6, changed: true })
        expect((await store.current()).html).toBe(heading + before)
        await store.reopen()
        expect(await store.send(reverse('redo', 'undo'))).toEqual({ kind: 'committed', version: 7, changed: true })
        expect((await store.current()).html).toBe(heading + after)
      } finally {
        await store.close()
      }
    },
  )
  it.skipIf(owner === 'actor' && !!sqliteUnavailable)(
    owner + ' reverses a full instance reset after restart, preserving siblings and refusing new pins',
    async () => {
      const store = owner === 'actor' ? actorFixture() : await serverFixture()
      const prefix = owner + ':' + Date.now() + ':'
      const parts = {
        action: { swap: link.id, use: { parts: { root: { style: { color: 'red' } } }, props: { label: '' } } },
      }
      const defaultUse = use.replace(button.id, group.id)
      const original = defaultUse.replace(
        '></doop-use>',
        ' overrides="' + escapeAttr(JSON.stringify(parts)) + '"></doop-use>',
      )
      const reset = {
        ...ids,
        type: 'reset-component-instance',
        requestId: prefix + 'all',
        baseVersion: 2,
        instanceId: 'abc123',
        componentId: group.id,
        revision: group.rev,
        expectedInstance: JSON.stringify({ parts }),
      }
      const reverse = (id: string, target: string) => ({
        ...ids,
        type: 'reverse-component-property',
        requestId: prefix + id,
        targetRequestId: prefix + target,
      })
      try {
        await store.replace(original, 2)
        expect(await store.send(reset)).toEqual({ kind: 'committed', version: 3, changed: true })
        expect((await store.current()).html).toBe(defaultUse)
        await store.reopen()
        expect(await store.send(reset)).toEqual({ kind: 'repeated', version: 3, changed: true })
        const undo = reverse('undo', 'all')
        await store.replace(heading + original.replace('red', 'green'), 4)
        expect((await store.send(undo)).kind).toBe('conflict')
        expect((await store.current()).html).toBe(heading + original.replace('red', 'green'))
        await store.replace(heading + defaultUse, 5)
        expect((await store.send(undo, 'bob')).kind).toBe('conflict')
        expect(await store.send(undo)).toEqual({ kind: 'committed', version: 6, changed: true })
        expect((await store.current()).html).toBe(heading + original)
        await store.reopen()
        expect(await store.send(reverse('redo', 'undo'))).toEqual({ kind: 'committed', version: 7, changed: true })
        expect((await store.current()).html).toBe(heading + defaultUse)
      } finally {
        await store.close()
      }
    },
  )
  it.skipIf(owner === 'actor' && !!sqliteUnavailable)(
    owner + ' reverses a single part reset after restart and rejects a newer override',
    async () => {
      const store = owner === 'actor' ? actorFixture() : await serverFixture()
      const prefix = owner + ':' + Date.now() + ':'
      const expectedPart = { style: { color: 'red' } }
      const raw = escapeAttr(JSON.stringify({ root: expectedPart }))
      const styled = pin.replace('></doop-use>', ` overrides="${raw}"></doop-use>`)
      const reset = {
        ...ids,
        type: 'reset-component-part',
        requestId: prefix + 'part',
        baseVersion: 2,
        instanceId: 'abc123',
        componentId: button.id,
        revision: button.rev,
        part: 'root',
        expectedPart,
      }
      const reverse = (id: string, target: string) => ({
        ...ids,
        type: 'reverse-component-property',
        requestId: prefix + id,
        targetRequestId: prefix + target,
      })
      try {
        await store.replace(styled, 2)
        expect(await store.send(reset)).toEqual({ kind: 'committed', version: 3, changed: true })
        expect((await store.current()).html).toBe(pin)
        await store.reopen()
        expect(await store.send(reset)).toEqual({ kind: 'repeated', version: 3, changed: true })
        const newer = (html: string) => html.replace('label="Buy"', 'label="Order"')
        await store.replace(newer(pin), 4)
        const undo = reverse('undo', 'part')
        expect((await store.send(undo, 'bob')).kind).toBe('conflict')
        expect((await store.send({ ...undo, restorePart: expectedPart })).kind).toBe('invalid')
        expect(await store.send(undo)).toEqual({ kind: 'committed', version: 5, changed: true })
        expect((await store.current()).html).toBe(newer(styled))
        await store.reopen()
        expect(await store.send(reverse('redo', 'undo'))).toEqual({ kind: 'committed', version: 6, changed: true })
        expect((await store.current()).html).toBe(newer(pin))
        const changed = newer(styled).replace('red', 'green')
        await store.replace(changed, 7)
        expect((await store.send(reverse('again', 'redo'))).kind).toBe('conflict')
        expect((await store.current()).html).toBe(changed)
      } finally {
        await store.close()
      }
    },
  )
  it.skipIf(owner === 'actor' && !!sqliteUnavailable).each([
    { position: 'keyed', child: button },
    { position: 'swapped', child: link },
    { position: 'slotted', child: button },
    { position: 'grandchild', child: button },
  ])(
    owner + ' restores a $position assignment after restart and preserves a newer sibling',
    async ({ position, child }) => {
      const slotted = position === 'slotted'
      const store = owner === 'actor' ? actorFixture() : await serverFixture()
      const prefix = owner + ':' + Date.now() + ':'
      const swap = escapeAttr(JSON.stringify({ buy: { swap: link.id, use: {} } }))
      const inner = use.replace('abc123', 'def456')
      const slot = `<template slot="body"><b>My content</b>${slotted ? inner : ''}</template>`
      const outer = use
        .replace(button.id, card.id)
        .replace('></doop-use>', (child === link ? ` overrides="${swap}"` : '') + '>' + slot + '</doop-use>')
      const middle = {
        instanceId: nestedInstanceId('abc123', 'group'),
        componentId: group.id,
        revision: group.rev,
        part: 'action',
      }
      const parent = {
        instanceId: 'abc123',
        componentId: card.id,
        revision: card.rev,
        ...(slotted
          ? { part: 'body', slotName: 'body' }
          : position === 'grandchild'
            ? { part: 'group', through: [middle] }
            : { part: 'buy' }),
      }
      const edit = {
        ...ids,
        type: 'set-component-property',
        requestId: prefix + 'nested',
        baseVersion: 2,
        componentId: child.id,
        revision: child.rev,
        instanceId: slotted
          ? 'def456'
          : position === 'grandchild'
            ? nestedInstanceId(middle.instanceId, middle.part)
            : nestedInstanceId(parent.instanceId, parent.part),
        parent,
        property: 'label',
        expected: { kind: 'inherit' },
        expectedValue: child === link ? 'Follow' : 'Buy',
        next: { kind: 'literal', value: 'Order' },
      }
      try {
        await store.replace(outer, 2)
        expect(await store.send(edit)).toEqual({ kind: 'committed', version: 3, changed: true })
        await store.reopen()
        expect(await store.send(edit)).toEqual({ kind: 'repeated', version: 3, changed: true })
        const source = (await store.current()).html
        expect(source).toContain('Order')
        if (child === link) expect(source).toContain(link.id)
        if (slotted)
          expect(source).toBe(outer.replace(inner, inner.replace('></doop-use>', ' label="Order"></doop-use>')))
        else expect(source).toContain(slot)
        const newer = (html: string) => heading + html.replace('My content', 'New content')
        await store.replace(newer(source), 4)
        const undo = {
          ...ids,
          type: 'reverse-component-property',
          requestId: prefix + 'undo',
          targetRequestId: edit.requestId,
        }
        expect(await store.send(undo)).toEqual({ kind: 'committed', version: 5, changed: true })
        expect((await store.current()).html).toBe(newer(outer))
      } finally {
        await store.close()
      }
    },
  )
  it.skipIf(owner === 'actor' && !!sqliteUnavailable)(
    owner + ' recovers guarded undo and redo after reopening the database',
    async () => {
      const store = owner === 'actor' ? actorFixture() : await serverFixture()
      const prefix = owner + ':' + Date.now() + ':'
      const reset = {
        ...ids,
        type: 'set-component-property',
        requestId: prefix + 'reset',
        baseVersion: 1,
        componentId: button.id,
        revision: button.rev,
        instanceId: 'abc123',
        property: 'label',
        expected: { kind: 'literal', value: 'Buy' },
        expectedValue: 'Buy',
        next: { kind: 'inherit' },
      }
      const undo = {
        ...ids,
        type: 'reverse-component-property',
        requestId: prefix + 'undo',
        targetRequestId: reset.requestId,
      }
      const redo = { ...undo, requestId: prefix + 'redo', targetRequestId: undo.requestId }
      try {
        expect(await store.send(reset)).toEqual({ kind: 'committed', version: 2, changed: true })
        expect((await store.current()).html).toBe(use)
        await store.reopen()
        expect(await store.send(reset)).toEqual({ kind: 'repeated', version: 2, changed: true })
        await store.replace(heading + use, 3)
        expect((await store.send(undo, 'bob')).kind).toBe('conflict')
        expect((await store.send({ ...undo, next: reset.expected })).kind).toBe('invalid')
        await expect(store.send(undo, 'ada', true)).rejects.toThrow('storage failed')
        expect((await store.current()).html).toBe(heading + use)
        expect(await store.send(undo)).toEqual({ kind: 'committed', version: 4, changed: true })
        expect((await store.current()).html).toBe(heading + pin)
        await store.reopen()
        expect(await store.send(undo)).toEqual({ kind: 'repeated', version: 4, changed: true })
        expect(await store.send(redo)).toEqual({ kind: 'committed', version: 5, changed: true })
        expect((await store.current()).html).toBe(heading + use)
        // After redo the property matches again, but the original inverse was spent.
        expect((await store.send({ ...undo, requestId: prefix + 'again' })).kind).toBe('conflict')
        const other = heading + pin.replace('Buy', 'Sold')
        await store.replace(other, 6)
        expect(
          (await store.send({ ...undo, requestId: prefix + 'undo-redo', targetRequestId: redo.requestId })).kind,
        ).toBe('conflict')
        expect((await store.current()).html).toBe(other)
      } finally {
        await store.close()
      }
    },
  )
}

for (const owner of ['server', 'actor'] as const) {
  it.skipIf(owner === 'actor' && !!sqliteUnavailable)(
    owner + ' retries a slot fill and undoes only that slot after a restart',
    async () => {
      const store = owner === 'actor' ? actorFixture() : await serverFixture()
      const prefix = owner + ':' + Date.now() + ':'
      const before = use.replace(button.id, card.id)
      const after = before.replace('></doop-use>', '>' + slotFill('body', 'body', 'New &amp; linked') + '</doop-use>')
      const set = {
        ...ids,
        type: 'set-component-slot-text',
        requestId: prefix + 'set',
        baseVersion: 2,
        instanceId: 'abc123',
        componentId: card.id,
        revision: card.rev,
        part: 'body',
        slotName: 'body',
        expectedText: '',
        next: 'New & linked',
      }
      const reverse = (id: string, target: string) => ({
        ...ids,
        type: 'reverse-component-property',
        requestId: prefix + id,
        targetRequestId: prefix + target,
      })
      try {
        await store.replace(before, 2)
        expect(await store.send(set)).toEqual({ kind: 'committed', version: 3, changed: true })
        expect((await store.current()).html).toBe(after)
        await store.reopen()
        expect(await store.send(set)).toEqual({ kind: 'repeated', version: 3, changed: true })
        const undo = reverse('undo', 'set')
        await store.replace(after.replace('New', 'Their'), 4)
        expect((await store.send(undo)).kind).toBe('conflict')
        await store.replace(heading + after, 5)
        expect((await store.send(undo)).kind).toBe('committed')
        expect((await store.current()).html).toBe(heading + before)
        await store.reopen()
        expect((await store.send(reverse('redo', 'undo'))).kind).toBe('committed')
        expect((await store.current()).html).toBe(heading + after)
      } finally {
        await store.close()
      }
    },
  )
}

for (const owner of ['server', 'actor'] as const) {
  it.skipIf(owner === 'actor' && !!sqliteUnavailable)(
    owner + ' commits, retries and reverses a mixed component batch as one unit',
    async () => {
      const store = owner === 'actor' ? actorFixture() : await serverFixture()
      const prefix = owner + ':' + Date.now() + ':'
      const panel = use.replace(button.id, card.id).replace('abc123', 'def456')
      const filled = panel.replace('></doop-use>', '>' + slotFill('body', 'body', 'Hello') + '</doop-use>')
      const label = {
        type: 'set-component-property',
        componentId: button.id,
        instanceId: 'abc123',
        revision: button.rev,
        property: 'label',
        expected: { kind: 'literal', value: 'Buy' },
        expectedValue: 'Buy',
        next: { kind: 'inherit' },
      }
      const fill = {
        type: 'set-component-slot-text',
        instanceId: 'def456',
        componentId: card.id,
        revision: card.rev,
        part: 'body',
        slotName: 'body',
        expectedText: '',
        next: 'Hello',
      }
      const batch = {
        ...ids,
        type: 'edit-component-batch',
        requestId: prefix + 'batch',
        baseVersion: 2,
        changes: [label, fill],
      }
      const reverse = (id: string, target: string) => ({
        ...ids,
        type: 'reverse-component-property',
        requestId: prefix + id,
        targetRequestId: prefix + target,
      })
      try {
        await store.replace(pin + filled, 2)
        expect((await store.send(batch)).kind).toBe('conflict')
        expect((await store.current()).html).toBe(pin + filled)
        await store.replace(pin + panel, 3)
        await expect(store.send(batch, 'ada', true)).rejects.toThrow('storage failed')
        expect((await store.current()).html).toBe(pin + panel)
        expect(await store.send(batch)).toEqual({ kind: 'committed', version: 4, changed: true })
        expect((await store.current()).html).toBe(use + filled)
        await store.reopen()
        expect(await store.send(batch)).toEqual({ kind: 'repeated', version: 4, changed: true })
        expect((await store.send({ ...batch, changes: [fill, label] })).kind).toBe('conflict')
        const undo = reverse('undo', 'batch')
        await store.replace(pin + filled, 5)
        expect((await store.send(undo)).kind).toBe('conflict')
        expect((await store.current()).html).toBe(pin + filled)
        await store.replace(heading + use + filled, 6)
        expect(await store.send(undo)).toEqual({ kind: 'committed', version: 7, changed: true })
        expect((await store.current()).html).toBe(heading + pin + panel)
        await store.reopen()
        expect(await store.send(reverse('redo', 'undo'))).toEqual({ kind: 'committed', version: 8, changed: true })
        expect((await store.current()).html).toBe(heading + use + filled)
      } finally {
        await store.close()
      }
    },
  )
}

for (const owner of ['server', 'actor'] as const) {
  it.skipIf(owner === 'actor' && !!sqliteUnavailable)(
    owner + ' detaches with a durable receipt and refuses to relink over later edits',
    async () => {
      const store = owner === 'actor' ? actorFixture() : await serverFixture()
      const prefix = owner + ':' + Date.now() + ':'
      const detach = {
        ...ids,
        type: 'detach-component-instance',
        requestId: prefix + 'detach',
        baseVersion: 1,
        instanceId: 'abc123',
        componentId: button.id,
        revision: button.rev,
      }
      const reverse = (id: string, target: string) => ({
        ...ids,
        type: 'reverse-component-property',
        requestId: prefix + id,
        targetRequestId: prefix + target,
      })
      try {
        expect(await store.send(detach)).toEqual({ kind: 'committed', version: 2, changed: true })
        const plain = (await store.current()).html
        expect(plain).toContain('data-doop-detached-from="cbutton001.1"')
        expect(plain).toContain('>Buy</button>')
        await store.reopen()
        expect(await store.send(detach)).toEqual({ kind: 'repeated', version: 2, changed: true })
        const undo = reverse('undo', 'detach')
        await store.replace(plain.replace('Buy', 'Edited'), 3)
        expect((await store.send(undo)).kind).toBe('conflict')
        await store.replace(heading + plain, 4)
        expect((await store.send(undo)).kind).toBe('committed')
        expect((await store.current()).html).toBe(heading + pin)
        await store.reopen()
        const redo = reverse('redo', 'undo')
        await store.replace(heading + use, 6)
        expect((await store.send(redo)).kind).toBe('conflict')
        await store.replace(heading + pin, 7)
        expect((await store.send(redo)).kind).toBe('committed')
        expect((await store.current()).html).toBe(heading + plain)
      } finally {
        await store.close()
      }
    },
  )
}

for (const owner of ['server', 'actor'] as const) {
  it.skipIf(owner === 'actor' && !!sqliteUnavailable)(
    owner + ' resets all slot fills and restores exact linked content from its durable receipt',
    async () => {
      const store = owner === 'actor' ? actorFixture() : await serverFixture()
      const prefix = owner + ':' + Date.now() + ':'
      const base = use.replace(button.id, card.id)
      const rich = base.replace(
        '></doop-use>',
        '><template slot="body"><b>Keep</b>' + pin.replace('abc123', 'def456') + '</template></doop-use>',
      )
      const reset = {
        ...ids,
        type: 'reset-component-slot-owner',
        requestId: prefix + 'clear',
        baseVersion: 2,
        instanceId: 'abc123',
        componentId: card.id,
        revision: card.rev,
      }
      const reverse = (id: string, target: string) => ({
        ...ids,
        type: 'reverse-component-property',
        requestId: prefix + id,
        targetRequestId: prefix + target,
      })
      try {
        await store.replace(rich, 2)
        expect(await store.send(reset)).toEqual({ kind: 'committed', version: 3, changed: true })
        expect((await store.current()).html).toBe(base)
        await store.reopen()
        expect(await store.send(reset)).toEqual({ kind: 'repeated', version: 3, changed: true })
        const undo = reverse('undo', 'clear')
        await store.replace(rich.replace('Keep', 'Edited'), 4)
        expect((await store.send(undo)).kind).toBe('conflict')
        await store.replace(heading + base, 5)
        expect((await store.send(undo)).kind).toBe('committed')
        expect((await store.current()).html).toBe(heading + rich)
        await store.reopen()
        const redo = reverse('redo', 'undo')
        await store.replace(rich.replace('Keep', 'Someone else'), 7)
        expect((await store.send(redo)).kind).toBe('conflict')
        await store.replace(heading + rich, 8)
        expect((await store.send(redo)).kind).toBe('committed')
        expect((await store.current()).html).toBe(heading + base)
      } finally {
        await store.close()
      }
    },
  )
}
