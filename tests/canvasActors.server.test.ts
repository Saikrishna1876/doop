import { exerciseFrameViews } from './support/frameViews.ts'
import {
  agentEditedSource,
  legacyDetachSample,
  agentControls,
  agentEmblem,
  agentSeal,
  agentUse,
  agentEditCount,
  exerciseAgentEdit,
} from './support/agentPropertyEdit'
import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import WebSocket from 'ws'
import { ttf } from './fontFiles'
import { Client, startServer, type Server } from './harness'
import { actors } from '../server/actorClient.ts'
import type { ActorFrame, FramesEvent, FramesIndex } from '../actors/actor'
import { findBrowserPath } from '../server/screenshot'
import type { Canvas, Frame, FrameVersionInfo, ServerMessage } from '../shared/types'
import { until } from './support/until'

/* canvas-actors end to end, on a real server and a local actor runtime
   (`bun run test:actors`; skipped without one). A flagged person's new
   canvases keep their frames in a canvas actor, browsers write edits
   straight to it, and the server folds them into the room, history and
   activity; everyone else's canvases are untouched. */

const ROOT = process.cwd()
const ACTORS = !!process.env.DURABLE_ACTORS_CONTROL_PLANE_URL
/* the suite's server makes an actor the one place a canvas's components and tokens are kept,
   which is off by default; the case about the default starts one without it */

/* several cases restart the server against a live actor runtime: a CI runner can
   take longer than vitest's 5s default for one restart, so the suite gets a minute */
describe.skipIf(!ACTORS)('canvas-actors', { timeout: 60_000 }, () => {
  let server: Server
  let ada: Client
  let bob: Client
  let canvas: Canvas
  let frame: Frame

  beforeAll(async () => {
    server = await startServer()
    ada = await new Client(server).signUp('ada@example.com', 'Ada')
    bob = await new Client(server).signUp('bob@example.com', 'Bob')
    await reboot(() => flags('enable', 'canvas-actors', 'ada@example.com'))
  }, 120_000)

  afterAll(() => server?.stop())

  it('leaves an unflagged person’s canvas as it is, with no actor', async () => {
    const plain = await json<Canvas>(bob.post('/api/canvases', { name: 'Plain' }))
    expect(plain.frameStore).toBeUndefined()
    expect((await bob.get(`/api/canvases/${plain.id}/actor`)).status).toBe(404)
  })

  it('gives a flagged person’s new canvas an actor, where server writes land', async () => {
    canvas = await json<Canvas>(ada.post('/api/canvases', { name: 'Dogfood' }))
    expect(canvas.frameStore).toBe('actor')
    frame = await json<Frame>(ada.post(`/api/canvases/${canvas.id}/frames`, { name: 'Hero', html: '<p>one</p>' }))
    await json(ada.patch(`/api/frames/${frame.id}`, { html: '<p>two</p>' }))
    await until(async () => (await actorSnapshot()).frames.find((f) => f.id === frame.id)?.html === '<p>two</p>')
  })

  it('refreshes a loaded reference from an actor main without replacing its source', async () => {
    const own = await json<Canvas>(ada.post('/api/canvases', { name: 'Lazy propagation' }))
    const path = '/api/canvases/' + own.id
    await json(ada.post(path + '/components', { name: 'Pill', html: '<span class="pill">First</span>' }))
    const child = await json<Frame>(
      ada.post(path + '/frames', {
        name: 'Copy',
        html: '<main><doop-use component="Pill"></doop-use></main>',
      }),
    )
    const stored = async () => (await actorSnapshot(own.id)).frames.find((f) => f.id === child.id)!
    const before = await stored()
    expect(before.html).toContain('<doop-use')
    await reboot()
    try {
      const read = async () => (await json<Canvas>(ada.get(path))).frames
      const loaded = await read()
      const main = loaded.find((f) => f.html.includes('data-doop-component='))!
      const view = async () =>
        (
          await json<{ views: { source?: string; rendered: number }[] }>(
            ada.get(path + '/frame-views?frameId=' + child.id + '&mode=source&version=1'),
          )
        ).views[0]!
      const initial = await view()
      expect(initial.source).toBe(before.html)
      await json(ada.patch('/api/frames/' + main.id, { html: main.html.replace('>First<', '>Second<') }))
      await until(async () => (await view()).rendered > initial.rendered)
      expect((await view()).source).toBe(before.html)
      expect((await read()).find((f) => f.id === child.id)!.html).toContain('>Second<')
      expect(await stored()).toMatchObject({ html: before.html, updatedAt: before.updatedAt })
    } finally {
      await reboot()
    }
  })

  it('keeps an unfinished actor stream read-only on cold and open pages and unavailable to token previews after restart', async () => {
    const own = await json<Canvas>(ada.post('/api/canvases', { name: 'Stream restart' }))
    const created = await json<Frame>(
      ada.post('/api/canvases/' + own.id + '/frames', { name: 'In progress', html: '<p>Start</p>' }),
    )
    const { secret } = await json<{ secret: string }>(ada.post('/api/agent-keys', { name: 'preview' }))
    const actor = actors.CanvasActor.get(own.id)
    await reboot(async () => {
      await actor.run(
        { type: 'append-frame-html', frameId: created.id, actor: { name: 'Ada' }, start: true, chunk: '<main>' },
        { leanFrames: true, compactFrames: true, fonts: [], pages: own.pages?.map((page) => page.id) ?? [] },
        { requestId: 'stream-for-impact' },
      )
      expect((await actor.frameStreams([created.id])).streaming).toEqual([created.id])
    })
    try {
      const read = async (mode: 'source' | 'composed') => {
        const url =
          '/api/canvases/' + own.id + '/frame-views?frameId=' + created.id + '&mode=' + mode + '&renderer=worker'
        const page = await json<{ views: unknown[] }>(ada.get(url))
        expect(page.views[0]).toMatchObject({
          frameId: created.id,
          kind: 'fallback',
          readOnly: true,
          streaming: true,
          html: expect.stringContaining('<main>'),
        })
        expect(page.views[0]).not.toHaveProperty('source')
      }
      await read('source')
      const response = await fetch(server.base + '/mcp', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json, text/event-stream',
          Authorization: 'Bearer ' + secret,
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 1,
          method: 'tools/call',
          params: { name: 'get_tokens', arguments: { canvas_id: own.id, impact_of: '--ink' } },
        }),
      })
      const result = (await response.json()).result
      expect(result.isError, result.content[0].text).toBeFalsy()
      expect(JSON.parse(result.content[0].text).impact).toMatchObject({
        coverage: 'partial',
        checked: 0,
        unavailable: [created.id],
      })
      await read('source')
      await read('composed')
    } finally {
      await reboot()
    }
  })

  it('saves a guarded agent edit once through MCP on the owning actor', async () => {
    const own = await json<Canvas>(ada.post('/api/canvases', { name: 'MCP properties' }))
    expect(own.frameStore).toBe('actor')
    await json(ada.post(`/api/canvases/${own.id}/components`, agentEmblem))
    await json(ada.post(`/api/canvases/${own.id}/components`, agentControls))
    const { component: seal } = await json<{ component: { id: string } }>(
      ada.post(`/api/canvases/${own.id}/components`, agentSeal),
    )
    const created = await json<Frame>(
      ada.post(`/api/canvases/${own.id}/frames`, {
        name: 'Badge copy',
        html: `<main>${agentUse(seal.id)}<p  id="other">Before</p></main>`,
      }),
    )
    const detachable = await json<Frame>(
      ada.post('/api/canvases/' + own.id + '/frames', {
        name: 'Detach copy',
        html: legacyDetachSample(seal.id),
        width: 240,
        height: 80,
      }),
    )
    const resettable = await json<Frame>(
      ada.post('/api/canvases/' + own.id + '/frames', {
        name: 'Reset copy',
        html: '<main>' + agentUse(seal.id) + '</main>',
        width: 240,
        height: 80,
      }),
    )
    const { secret } = await json<{ secret: string }>(ada.post('/api/agent-keys', { name: 'guarded edit' }))
    const actor = actors.CanvasActor.get(own.id)
    const source = async () => (await actor.frames([created.id]))[0]!.html
    const before = await source()
    expect(before).toContain('>My note</b>')
    await reboot(undefined, { DOOP_TEST_COMPONENT_CUTOVER: 'true' })
    try {
      const url = '/api/canvases/' + own.id + '/frame-views?frameId=' + created.id
      expect((await bob.get(url)).status).toBe(403)
      const cold = await actorStats()
      await exerciseFrameViews(ada, own.id, created.id, before)
      expect(await actorStats()).toMatchObject({ open: cold.open, htmlChars: cold.htmlChars })
      await exerciseAgentEdit(server.base, secret, own.id, created.id, detachable.id, resettable.id)
      expect(await actor.pendingPropertyVersion(created.id)).toBeNull()
    } finally {
      await reboot()
    }
    // After restart only the parent label and the two resets changed the source. Actors file each changed request once.
    const cutSource = (await actor.frames([detachable.id]))[0]!.html
    expect(cutSource).toContain('data-doop-detached-from=')
    expect(cutSource).toContain('>Keep this</b>')
    expect(cutSource).toContain('title="mine"')
    expect(cutSource).toContain('<em>Still here</em>')
    expect(cutSource).toContain('>My note</b>')
    expect(cutSource).toContain('label="Still linked"')
    const resetSource = (await actor.frames([resettable.id]))[0]!.html
    expect(resetSource).toContain('<doop-use component=')
    expect(resetSource).not.toContain('overrides=')
    expect(resetSource).not.toContain('label="Before"')
    expect(resetSource).not.toContain('My note')
    expect(resetSource).not.toContain('<template slot=')

    expect(await source()).toBe(agentEditedSource(before))
    const versions = await json<FrameVersionInfo[]>(ada.get(`/api/frames/${created.id}/versions`))
    expect(versions).toHaveLength(agentEditCount)

    /* its rows say what the frames use as the actor stores them, edits of frames out of memory
       among them, and still do once one is renamed from there */
    const stored = await actor.frames([created.id, detachable.id, resettable.id])
    const uses = () => {
      const rows = frameUses(own.id)
      for (const { id, html } of stored) expect(rows[id]).toMatchObject({ known: true, length: html.length })
      return rows
    }
    let filed = {}
    await reboot(() => void (filed = uses()))
    /* this one has no overrides left: what it places is what its text names */
    const named = [...resetSource.matchAll(/<doop-use component="([^"]+)"/g)].map((match) => match[1]!)
    expect(named).toHaveLength(1)
    expect(filed).toMatchObject({ [resettable.id]: { placed: { [named[0]!]: 1 } } })
    const socket = await actorSocket(ada, own.id, resettable.id)
    await socket.edit(resettable.id, { name: 'Reset copy, renamed' })
    socket.close()
    await until(async () =>
      (await json<Canvas>(ada.get(`/api/canvases/${own.id}`))).frames.some((f) => f.name === 'Reset copy, renamed'),
    )
    await reboot(() => expect(uses()).toEqual(filed))
  }, 120_000)

  it('edits an actor instance stored expanded before enabling compact storage and reopens the compact result', async () => {
    await reboot(undefined, { DOOP_COMPACT_FRAME_STORAGE: 'false' })
    try {
      const canvas = await json<Canvas>(ada.post('/api/canvases', { name: 'Legacy storage' }))
      expect(canvas.frameStore).toBe('actor')
      const path = '/api/canvases/' + canvas.id
      await json(ada.post(path + '/components', { name: 'Badge', html: '<b data-doop-prop="label">Hi</b>' }))
      const page = await json<Frame>(
        ada.post(path + '/frames', {
          name: 'Badge copy',
          html: '<main><doop-use component="Badge" label="Old"></doop-use><!-- keep --></main>',
        }),
      )
      const actor = actors.CanvasActor.get(canvas.id)
      const stored = async () => (await actor.frames([page.id]))[0]!
      const before = await stored()
      expect(before.html).toContain('data-doop-instance=')
      const instanceId = /data-doop-id="([a-z0-9]{6})"/.exec(before.html)![1]
      await reboot()
      const def = (await json<Canvas>(ada.get(path))).components!.find((d) => d.name === 'Badge')!
      expect((await stored()).html).toBe(before.html)
      const command = {
        type: 'set-component-property',
        canvasId: canvas.id,
        frameId: page.id,
        baseVersion: before.updatedAt,
        requestId: 'actor:' + Date.now() + ':upgrade',
        componentId: def.id,
        revision: def.rev,
        instanceId,
        property: 'label',
        expected: { kind: 'literal', value: 'Old' },
        expectedValue: 'Old',
        next: { kind: 'literal', value: 'New' },
      }
      const send = () =>
        json<{ kind: string }>(
          ada.patch('/api/frames/' + page.id + '/component-property', { command, actor: { clientId: 'tab' } }),
        )
      expect((await send()).kind).toBe('committed')
      expect((await stored()).html).toContain('id="' + instanceId + '" label="New"')
      await reboot()
      expect((await send()).kind).toBe('repeated')
      const reopened = (await json<Canvas>(ada.get(path))).frames.find((f) => f.id === page.id)!
      expect(reopened.html).toContain('>New</b>')
      expect(reopened.html).toContain('<!-- keep -->')
    } finally {
      await reboot()
    }
  })

  it('files a direct edit once, including an actor commit made while the server was down', async () => {
    const own = await json<Canvas>(ada.post('/api/canvases', { name: 'Direct properties' }))
    expect(own.frameStore).toBe('actor')
    await json(
      ada.post(`/api/canvases/${own.id}/components`, { name: 'Badge', html: '<b data-doop-prop="label">Hi</b>' }),
    )
    const page = await json<Frame>(
      ada.post(`/api/canvases/${own.id}/frames`, {
        name: 'Badge copy',
        html: '<main><doop-use component="Badge" label="Old"></doop-use><p  id="other">Old</p></main>',
      }),
    )
    const sibling = '<main>' + 'x '.repeat(5000) + '</main>'
    await json(ada.post('/api/canvases/' + own.id + '/frames', { name: 'Leave cold', html: sibling }))
    const actor = actors.CanvasActor.get(own.id)
    const stored = async () => (await actor.frames([page.id]))[0]!
    const source = (await stored()).html
    const instanceId = /id="([a-z0-9]{6})" label="Old"/.exec(source)![1]
    const def = (await json<Canvas>(ada.get(`/api/canvases/${own.id}`))).components!.find((d) => d.name === 'Badge')!
    const path = `/api/frames/${page.id}`
    const send = (command: unknown) => ada.patch(path + '/component-property', { command, actor: { clientId: 'tab' } })
    const versions = () => json<FrameVersionInfo[]>(ada.get(path + '/versions'))
    const inMemory = async () =>
      (await json<Canvas>(ada.get(`/api/canvases/${own.id}`))).frames.find((f) => f.id === page.id)!
    const edit = {
      type: 'set-component-property',
      canvasId: own.id,
      frameId: page.id,
      baseVersion: page.updatedAt,
      requestId: `actor:${Date.now()}:first`,
      componentId: def.id,
      instanceId,
      revision: def.rev,
      property: 'label',
      expected: { kind: 'literal', value: 'Old' },
      expectedValue: 'Old',
      next: { kind: 'literal', value: 'New' },
    }
    await reboot()
    expect((await send({ ...edit, requestId: `server:${Date.now()}:wrong` })).status).toBe(409)
    const answer = await json<{ kind: string; version: number }>(send(edit))
    expect(answer.kind).toBe('committed')
    const held = (await actorStats()).htmlChars
    expect(held).toBeGreaterThan(0)
    expect(held).toBeLessThan(sibling.length)
    expect(await stored()).toMatchObject({
      html: source.replace('label="Old"', 'label="New"'),
      updatedAt: answer.version,
    })
    expect((await inMemory()).html).toContain('>New</b>')
    expect(await json(send(edit))).toEqual({ ...answer, kind: 'repeated' })
    expect(await actor.pendingPropertyVersion(page.id)).toBeNull()
    const first = await versions()
    expect(first).toHaveLength(1)
    expect((await json<{ html: string }>(ada.get(path + '/versions/' + first[0]!.id))).html).toContain('>Old</b>')
    const undo = {
      type: 'reverse-component-property',
      canvasId: own.id,
      frameId: page.id,
      requestId: `actor:${Date.now()}:undo`,
      targetRequestId: edit.requestId,
    }
    expect(await json(send(undo))).toMatchObject({ kind: 'committed' })
    expect((await stored()).html).toBe(source)
    expect(await versions()).toHaveLength(2)

    // No room event or reply can reach this process. A cold history read
    // must recover from the actor's own durable version, even after
    // switching to expanded storage while the server is offline.
    await reboot(
      async () => {
        const again = { ...edit, requestId: `actor:${Date.now()}:offline` }
        expect(
          await actor.propertyEdit(page.id, 'actor-test', again, { name: 'Ada', kind: 'user', color: '#123' }),
        ).toMatchObject({ kind: 'committed' })
        expect(await actor.pendingPropertyVersion(page.id)).toMatchObject({ requestId: again.requestId, html: source })
      },
      { DOOP_COMPACT_FRAME_STORAGE: 'false' },
    )
    expect((await send(edit)).status).toBe(422)
    expect((await inMemory()).html).toContain('>New</b>')
    const recovered = await versions()
    expect(recovered).toHaveLength(3)
    expect(await actor.pendingPropertyVersion(page.id)).toBeNull()
    expect(await versions()).toEqual(recovered)
    await reboot()
    const restored = await json<{ frame: Frame }>(ada.post(path + '/versions/' + first[0]!.id + '/restore', {}))
    expect(restored.frame.html).toContain('>Old</b>')
    expect((await stored()).html).toBe(source)
    await reboot()
    expect((await inMemory()).html).toContain('>Old</b>')
    const fresh = { ...edit, requestId: 'actor:' + Date.now() + ':reopened', baseVersion: (await stored()).updatedAt }
    expect(await json(send(fresh))).toMatchObject({ kind: 'committed' })
    expect((await stored()).html).toBe(source.replace('label="Old"', 'label="New"'))
    await reboot()
  }, 120_000)

  it('stores what ingest brings in, and an element comment’s stamp, in the actor', async () => {
    /* imports and comment anchoring write through the canvas write entry, as server writes do */
    const synced = await json<Canvas>(ada.post('/api/canvases', { name: 'Synced' }))
    expect(synced.frameStore).toBe('actor')
    const { secret } = await json<{ secret: string }>(
      ada.post(`/api/canvases/${synced.id}/sync-keys`, { name: 'Admin app' }),
    )
    const sync = (body: string) =>
      json<{ frameId: string }>(
        fetch(`${server.base}/ingest/${secret}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            page: '/orders',
            title: 'Orders',
            html: `<html><head></head><body>${body}</body></html>`,
          }),
        }),
      )
    const { frameId } = await sync('<h1>Orders</h1><p>first</p>')
    const inActor = async () => (await actorSnapshot(synced.id)).frames.find((f) => f.id === frameId)?.html ?? ''
    await until(async () => (await inActor()).includes('first'))

    const comment = await json<{ elementId?: string }>(
      ada.post(`/api/frames/${frameId}/comments`, { selector: 'body > h1', text: 'Bigger', x: 1, y: 1 }),
    )
    expect(comment.elementId).toBeTruthy()
    await until(async () => (await inActor()).includes(`data-doop-id="${comment.elementId}"`))
  })

  it('takes in an edit a browser writes straight to the actor', async () => {
    const room = await joinRoom(ada)
    const socket = await actorSocket(ada)
    const committed = await socket.edit(frame.id, { html: '<p>typed in the browser</p>', name: 'Hero, edited' })
    expect(committed).toMatchObject({ html: '<p>typed in the browser</p>', updatedBy: 'Ada' })

    /* the room carries it to everyone, as any edit */
    await until(() =>
      room.messages.some(
        (m) => m.type === 'frame:updated' && m.frame.id === frame.id && m.frame.html === '<p>typed in the browser</p>',
      ),
    )
    const read = await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))
    expect(read.frames.find((f) => f.id === frame.id)).toMatchObject({
      name: 'Hero, edited',
      html: '<p>typed in the browser</p>',
    })
    /* design history kept the state the edit replaced */
    const versions = await json<FrameVersionInfo[]>(ada.get(`/api/frames/${frame.id}/versions`))
    expect(versions.length).toBeGreaterThan(0)
    socket.close()
    room.close()
  })

  it('refuses a read-only socket and keeps sign-off and page moves on the app API', async () => {
    const socket = await actorSocket(ada)
    await expect(socket.edit(frame.id, { pageId: 'elsewhere' } as never)).rejects.toThrow(/app API/)
    socket.close()
    expect((await bob.get(`/api/canvases/${canvas.id}/actor`)).status).toBe(403)
  })

  it('closes a removed member’s actor socket and refuses them a new one', async () => {
    await json(ada.post(`/api/canvases/${canvas.id}/members`, { email: 'bob@example.com' }))
    const socket = await actorSocket(bob)
    const members = await json<{ userId: string; name: string }[]>(ada.get(`/api/canvases/${canvas.id}/members`))
    const bobId = members.find((member) => member.name === 'Bob')!.userId
    expect((await ada.delete(`/api/canvases/${canvas.id}/members/${bobId}`)).status).toBe(200)
    await socket.closed
    expect((await bob.get(`/api/canvases/${canvas.id}/actor`)).status).toBe(403)
  })

  it('closes workspace sockets and stale tickets without disturbing a personal canvas', async () => {
    const { id } = await json<{ id: string }>(ada.post('/api/workspaces', { name: 'Team' }))
    const path = '/api/workspaces/' + id
    const { member } = await json<{ member: { userId: string } }>(
      ada.post(path + '/members', { email: 'bob@example.com' }),
    )
    const create = (name: string, workspaceId?: string) =>
      json<Canvas>(ada.post('/api/canvases', { name, workspaceId }))
    const team = await create('Team', id)
    const moved = await create('Moved', id)
    const personal = await create('Personal')
    const inside = await actorSocket(bob, team.id)
    const stale = await actorSocket(bob, moved.id)
    const unaffected = await actorSocket(ada, personal.id)
    const actor = actors.CanvasActor.get(personal.id)
    const version = await actor.accessVersion()
    /* A database move left the server's copy and the socket with the old workspace role. */
    await server.sql(`update canvases set workspace_id = null where id = '${moved.id}'`)
    expect((await ada.delete(path + '/members/' + member.userId)).status).toBe(200)
    await Promise.all([inside.closed, stale.closed])
    expect((await bob.get(`/api/canvases/${team.id}/actor`)).status).toBe(403)
    expect(await actor.accessVersion()).toBe(version)
    unaffected.close()
  })

  it('closes a workspace socket held across a restart when the workspace is deleted', async () => {
    const { id } = await json<{ id: string }>(ada.post('/api/workspaces', { name: 'Temporary' }))
    const path = '/api/workspaces/' + id
    await json(ada.post(path + '/members', { email: 'bob@example.com' }))
    const team = await json<Canvas>(ada.post('/api/canvases', { name: 'Team', workspaceId: id }))
    const socket = await actorSocket(bob, team.id)
    await reboot()
    expect((await ada.delete(path)).status).toBe(200)
    await socket.closed
    expect((await bob.get(`/api/canvases/${team.id}/actor`)).status).toBe(403)
  })

  it('revokes a link-only visitor after restart without affecting other shared actors', async () => {
    const visitor = await new Client(server).signUp('viewer@example.com', 'Visitor')
    const { id: userId } = await json<{ id: string }>(visitor.get('/api/me'))
    const share = async (name: string) => {
      const { id } = await json<Canvas>(ada.post('/api/canvases', { name }))
      await json(ada.patch('/api/canvases/' + id, { linkAccess: 'edit' }))
      await until(async () => (await actors.CanvasActor.get(id).accessVersion()) > 0)
      return id
    }
    const visited = await share('Visited')
    const other = await share('Other shared canvas')
    const socket = await actorSocket(visitor, visited)
    const version = () => actors.CanvasActor.get(other).accessVersion()
    const previous = await version()
    await reboot(undefined, { ADMIN_EMAILS: 'ada@example.com' })
    expect((await ada.post('/api/auth/admin/ban-user', { userId })).status).toBe(200)
    await socket.closed
    expect(await version()).toBe(previous)
    await ada.delete('/api/canvases/' + visited)
    await ada.delete('/api/canvases/' + other)
  })

  it('closes a banned account’s actor socket after the canvas was dropped from memory', async () => {
    await reboot(undefined, { CANVAS_IDLE_MS: '1500', ADMIN_EMAILS: 'ada@example.com' })
    await json(ada.post(`/api/canvases/${canvas.id}/members`, { email: 'bob@example.com' }))
    const members = await json<{ userId: string; name: string }[]>(ada.get(`/api/canvases/${canvas.id}/members`))
    const bobId = members.find((member) => member.name === 'Bob')!.userId
    /* a socket with no room open: the canvas goes idle and is dropped while it stays open */
    const socket = await actorSocket(bob)
    const loaded = await loadedCanvases()
    await until(async () => (await loadedCanvases()) < loaded)
    /* a ban touches no canvas route, so nothing loads the canvas again first */
    expect((await ada.post('/api/auth/admin/ban-user', { userId: bobId })).status).toBe(200)
    await socket.closed
    /* the ban signed him out too: back in, for the cases after this one */
    expect((await ada.post('/api/auth/admin/unban-user', { userId: bobId })).status).toBe(200)
    bob = new Client(server)
    expect(
      (await bob.post('/api/auth/sign-in/email', { email: 'bob@example.com', password: 'password12345' })).status,
    ).toBe(200)
  }, 60_000)

  it('keeps a frame’s source in the actor: what the canvas supplies is never stored there', async () => {
    await json(ada.post(`/api/canvases/${canvas.id}/tokens`, { name: '--brand', type: 'color', value: '#ff0000' }))
    const styled = await json<Frame>(
      ada.post(`/api/canvases/${canvas.id}/frames`, { name: 'Styled', html: '<p>plain</p>' }),
    )
    const inActor = async () => (await actorSnapshot()).frames.find((f) => f.id === styled.id)?.html
    const rendered = async () =>
      (await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))).frames.find((f) => f.id === styled.id)?.html
    const socket = await actorSocket(ada)
    /* a browser's edit is its source: the server takes it in and has nothing to add */
    const source = '<p style="color: var(--brand)">branded</p>'
    await socket.edit(styled.id, { html: source })
    /* read as a client that does not compose, the token's value is there */
    await until(async () => {
      const html = await rendered()
      return !!html?.includes('data-doop-tokens') && html.includes('branded')
    })
    expect(await inActor()).toBe(source)

    /* a token value change writes nothing to the actor */
    const stamp = (await actorSnapshot()).frames.find((f) => f.id === styled.id)?.updatedAt
    await json(ada.put(`/api/canvases/${canvas.id}/tokens/${encodeURIComponent('--brand')}`, { value: '#00ff00' }))
    await until(async () => !!(await rendered())?.includes('--brand:#00ff00'))
    expect(await inActor()).toBe(source)
    expect((await actorSnapshot()).frames.find((f) => f.id === styled.id)?.updatedAt).toBe(stamp)

    /* a browser on an older bundle still writes the blocks it was sent: the server
       takes the edit in and puts the source back */
    const composed =
      '<html><head><style data-doop-tokens>:root{--brand:#ff0000}</style></head>' +
      '<body><p style="color: var(--brand)">from an old tab</p></body></html>'
    await socket.edit(styled.id, { html: composed })
    socket.close()
    await until(async () => {
      const html = await inActor()
      return !!html?.includes('from an old tab') && !html.includes('data-doop-tokens')
    })
  })

  it('keeps component instances as references in the actor, and writes no frame when a main changes', async () => {
    /* compact frame storage (server/frameRest.ts): the actor holds a frame as a row does */
    const made = await ada.post(`/api/canvases/${canvas.id}/components`, {
      name: 'Badge',
      html: '<span class="badge"><b data-doop-prop="label">Hi</b></span>',
    })
    expect(made.status).toBe(200)
    const page = await json<Frame>(
      ada.post(`/api/canvases/${canvas.id}/frames`, {
        name: 'Uses a badge',
        html: '<main><doop-use component="Badge" label="New"></doop-use></main>',
      }),
    )
    /* in memory and on the wire: written out, as ever */
    expect(page.html).toContain('data-doop-instance')
    expect(page.html).toContain('>New</b>')
    const inActor = async () => (await actorSnapshot()).frames.find((f) => f.id === page.id)
    const inMemory = async () =>
      (await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))).frames.find((f) => f.id === page.id)!
    await until(async () => !!(await inActor())?.html.includes('<doop-use'))
    const before = (await inActor())!
    expect(before.html).not.toContain('data-doop-instance')
    expect(before.html).toContain('label="New"')

    /* the main changes: the frame follows in memory, and nothing is written to the actor */
    const frames = (await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))).frames
    const main = frames.find((f) => f.html.includes('data-doop-component='))!
    await json(ada.patch(`/api/frames/${main.id}`, { html: main.html.replace('class="badge"', 'class="badge fresh"') }))
    await until(async () => (await inMemory()).html.includes('badge fresh'))
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await inActor()).toMatchObject({ html: before.html, updatedAt: before.updatedAt })

    /* a browser writes the frame to the actor with its instances written out: the server
       takes the edit in and the actor ends up holding the frame at rest again */
    const socket = await actorSocket(ada, canvas.id, page.id)
    /* more new than old, so design history files the document it replaced */
    const typed = (await inMemory()).html.replace('<main>', `<main>${'<p>typed in the browser</p>'.repeat(60)}`)
    const committed = await socket.edit(page.id, { html: typed })
    expect(committed.html).toContain('data-doop-instance')
    await until(async () => {
      const held = (await inActor())!.html
      return held.includes('typed in the browser') && held.includes('<doop-use') && !held.includes('data-doop-instance')
    })
    expect((await inMemory()).html).toContain('typed in the browser')
    expect((await inMemory()).html).toContain('badge fresh')
    socket.close()

    /* a version of it is stored at rest too */
    await until(async () => (await json<FrameVersionInfo[]>(ada.get(`/api/frames/${page.id}/versions`))).length > 0)
    await reboot()
    const stored = JSON.parse(
      dbScript(`
        const rows = await db.select().from(t.frameVersions).where(eq(t.frameVersions.frameId, ${JSON.stringify(page.id)}))
        console.log(JSON.stringify(rows.map((row) => row.html)))
      `),
    ) as string[]
    await reboot()
    expect(stored.length).toBeGreaterThan(0)
    for (const html of stored) expect(html).not.toContain('data-doop-instance')

    /* after a restart the frame is read from the actor and rendered from its component */
    const reread = await inMemory()
    expect(reread.html).toContain('data-doop-instance')
    expect(reread.html).toContain('badge fresh')
    expect(reread.html).toContain('>New</b>')
    expect(reread.html).toContain('typed in the browser')
    expect(reread.html).not.toContain('<doop-use')
  })

  it('keeps sign-off when a browser saves an approved frame unchanged', async () => {
    /* the actor tells a design change by the bytes it holds, which are the frame at rest:
       a browser's save of the same design, written out, is no change of the design */
    const page = await json<Frame>(
      ada.post(`/api/canvases/${canvas.id}/frames`, {
        name: 'Approved badge',
        html: '<main><doop-use component="Badge" label="Signed off"></doop-use></main>',
      }),
    )
    const inActor = async () => (await actorSnapshot()).frames.find((f) => f.id === page.id)
    await until(async () => !!(await inActor())?.html.includes('<doop-use'))
    const read = async () =>
      (await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))).frames.find((f) => f.id === page.id)!
    const approved = await ada.put(`/api/frames/${page.id}/approval`, {
      status: 'ready_for_dev',
      expectedUpdatedAt: (await read()).updatedAt,
    })
    expect(approved.status).toBe(200)
    await until(async () => (await inActor())?.approval?.status === 'ready_for_dev')

    const socket = await actorSocket(ada, canvas.id, page.id)
    await socket.edit(page.id, { html: (await read()).html })
    await until(async () => {
      const held = (await inActor())!
      return held.html.includes('<doop-use') && held.approval?.status === 'ready_for_dev'
    })
    expect((await read()).approval?.status).toBe('ready_for_dev')
    socket.close()
  })

  it('keeps the canvas’s components, their revisions, tokens and themes in its actor', async () => {
    const actor = actors.CanvasActor.get(canvas.id)
    const inMemory = () => componentsOf(canvas.id)
    const agrees = () => contentAgrees(canvas.id)
    /* the components the cases above made are there, each as memory holds it, without its history */
    await until(agrees)
    const badge = (await inMemory()).find((def) => def.name === 'Badge')!
    const [kept] = await actor.componentsOf([badge.id])
    expect(kept?.def).toMatchObject({ name: 'Badge', template: expect.stringContaining('badge fresh') })
    expect(kept?.def).not.toHaveProperty('history')
    /* its main changed once above: the state before is a kept revision */
    const revisions = (await actor.content()).revisions.filter((entry) => entry.componentId === badge.id)
    expect(revisions.map((entry) => entry.rev)).toEqual([1])
    expect((await actor.revisionsOf(revisions))[0]?.snapshot).toMatchObject({ rev: 1 })

    /* tokens and themes follow as they change */
    await json(ada.post(`/api/canvases/${canvas.id}/tokens`, { name: '--color-ink', type: 'color', value: '#111111' }))
    await json(ada.post(`/api/canvases/${canvas.id}/tokens`, { name: '--radius-card', type: 'radius', value: '8px' }))
    await json(ada.put(`/api/canvases/${canvas.id}/token-themes`, { themes: ['dark'] }))
    const names = async () => (await actor.content()).tokens.map((token) => token.name)
    await until(async () => {
      const content = await actor.content()
      const kept = content.tokens.map((token) => token.name)
      return (
        kept.includes('--color-ink') &&
        kept.includes('--radius-card') &&
        JSON.stringify(content.settings.tokenThemes) === '["dark"]'
      )
    })
    expect((await actor.content()).tokens.find((token) => token.name === '--color-ink')?.token).toMatchObject({
      type: 'color',
      value: '#111111',
    })
    await json(ada.delete(`/api/canvases/${canvas.id}/tokens/${encodeURIComponent('--radius-card')}`))
    await until(async () => !(await names()).includes('--radius-card'))
    expect(await names()).toContain('--color-ink')

    /* a component deleted from the canvas is kept, as deleted, like its row */
    await json(ada.delete(`/api/canvases/${canvas.id}/components/${badge.id}`))
    await until(async () => (await actor.componentsOf([badge.id]))[0]?.def.status === 'deleted')
    await json(ada.post(`/api/canvases/${canvas.id}/components/${badge.id}/undelete`, {}))
    await until(agrees)

    /* a copy of the canvas is seeded whole into its own actor before it is answered: frames,
       components, tokens and themes */
    const copy = await json<Canvas>(ada.post(`/api/canvases/${canvas.id}/duplicate`, {}))
    const copied = actors.CanvasActor.get(copy.id)
    expect(copy.frameStore).toBe('actor')
    expect((await copied.index()).frames.map((entry) => entry.id).sort()).toEqual(copy.frames.map((f) => f.id).sort())
    const content = await copied.content()
    expect(content.components.length).toBe((copy.components ?? []).length)
    expect(content.components.length).toBeGreaterThan(0)
    expect(content.tokens.some((token) => token.name === '--color-ink')).toBe(true)
    expect(content.settings.tokenThemes).toEqual(['dark'])
    /* and none of its content in Postgres */
    let rows: ContentRows | undefined
    await reboot(() => (rows = contentRows(copy.id)))
    expect(rows).toEqual({ components: 0, revisions: 0, tokens: 0, frameStore: 'actor' })
    /* and a deleted canvas leaves nothing behind in its actor */
    expect((await ada.delete(`/api/canvases/${copy.id}`)).status).toBe(200)
    await until(async () => (await copied.content()).components.length === 0)
    await new Promise((resolve) => setTimeout(resolve, 300))
    expect(await copied.content()).toMatchObject({ components: [], revisions: [], tokens: [], settings: {} })
  })

  it('makes the actor the one place the canvas’s components, their revisions and its tokens are kept', async () => {
    const read = () => json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))
    const revisions = (id: string) =>
      json<{ rev: number; revisions: { rev: number }[] }>(
        ada.get(`/api/canvases/${canvas.id}/components/${id}/revisions`),
      )
    const tokens = () => json<{ name: string; value: string }[]>(ada.get(`/api/canvases/${canvas.id}/tokens`))
    const actor = actors.CanvasActor.get(canvas.id)
    /* a component nothing uses, deleted below */
    await json(
      ada.post(`/api/canvases/${canvas.id}/components`, {
        name: 'Pill',
        html: '<span class="pill"><b data-doop-prop="label">Hi</b></span>',
      }),
    )

    /* its actor holds everything memory has */
    await until(() => contentAgrees(canvas.id))
    const before = await read()
    const badge = before.components!.find((def) => def.name === 'Badge')!
    const history = await revisions(badge.id)
    expect(history.revisions.map((entry) => entry.rev)).toEqual([1])
    const tokensBefore = await tokens()
    expect(tokensBefore.map((token) => token.name)).toContain('--color-ink')
    expect(before.tokenThemes).toEqual(['dark'])
    const page = before.frames.find((f) => f.name === 'Uses a badge')!

    /* and none of it is left in Postgres */
    let rows: ContentRows | undefined
    await reboot(() => (rows = contentRows(canvas.id)))
    expect(rows).toEqual({ components: 0, revisions: 0, tokens: 0, frameStore: 'actor' })

    /* after a restart it is read from the actor: by a route that reads no frame first */
    expect(await revisions(badge.id)).toEqual(history)
    const after = await read()
    expect(after.frameStore).toBe('actor')
    expect(byName(after.components)).toEqual(byName(before.components))
    expect(await tokens()).toEqual(tokensBefore)
    expect(after.tokenThemes).toEqual(['dark'])
    /* a frame the actor holds as references is rendered from those components */
    const reread = after.frames.find((f) => f.id === page.id)!
    expect(reread.html).toContain('data-doop-instance')
    expect(reread.html).toContain('badge fresh')
    expect(reread.html).toContain('>New</b>')
    expect(reread.html).not.toContain('<doop-use')

    /* what changes now is written to the actor alone: a component's main, a token, a deleted component */
    const main = after.frames.find((f) => f.html.includes('class="badge fresh" data-doop-component='))!
    await json(ada.patch(`/api/frames/${main.id}`, { html: main.html.replace('badge fresh', 'badge fresher') }))
    await json(ada.put(`/api/canvases/${canvas.id}/tokens/${encodeURIComponent('--color-ink')}`, { value: '#222222' }))
    const pill = after.components!.find((def) => def.name === 'Pill')!
    await json(ada.delete(`/api/canvases/${canvas.id}/components/${pill.id}`))
    await until(() => contentAgrees(canvas.id))
    await until(async () => (await actor.componentsOf([pill.id]))[0]?.def.status === 'deleted')
    await until(async () =>
      (await actor.content()).tokens.some((token) => token.name === '--color-ink' && token.token.value === '#222222'),
    )
    const changed = await read()
    expect(changed.components!.find((def) => def.id === badge.id)!.rev).toBe(badge.rev + 1)

    await reboot(() => (rows = contentRows(canvas.id)))
    expect(rows).toEqual({ components: 0, revisions: 0, tokens: 0, frameStore: 'actor' })
    const kept = await read()
    expect(byName(kept.components)).toEqual(byName(changed.components))
    expect(kept.components!.find((def) => def.id === pill.id)).toMatchObject({ status: 'deleted' })
    expect((await revisions(badge.id)).revisions.map((entry) => entry.rev)).toEqual([1, 2])
    expect((await tokens()).find((token) => token.name === '--color-ink')?.value).toBe('#222222')
    expect(kept.frames.find((f) => f.id === page.id)!.html).toContain('badge fresher')
    await json(ada.post(`/api/canvases/${canvas.id}/components/${pill.id}/undelete`, {}))
    await until(async () => (await actor.componentsOf([pill.id]))[0]?.def.status === undefined)
  })

  it.skipIf(!findBrowserPath())(
    'renders a frame of a canvas that is not in memory from the components its actor keeps',
    async () => {
      await json(
        ada.post(`/api/canvases/${canvas.id}/components`, {
          name: 'Swatch',
          html: '<div style="width:200px;height:100px;background:#00aa00"></div>',
        }),
      )
      const page = await json<Frame>(
        ada.post(`/api/canvases/${canvas.id}/frames`, {
          name: 'Uses a swatch',
          html: '<body style="margin:0"><doop-use component="Swatch"></doop-use></body>',
          width: 200,
          height: 100,
        }),
      )
      /* the frame refers to the definition only once the actor has confirmed it holds it */
      await until(async () => {
        const held = (await actorSnapshot()).frames.find((f) => f.id === page.id)
        return !!held?.html.includes('<doop-use') && !held.html.includes('data-doop-instance')
      })
      await until(() => contentAgrees(canvas.id))
      await reboot()
      /* nothing has opened the canvas: the render reads the one frame, and the components first */
      const response = await fetch(`${server.base}/i/${page.id}.png?scale=1`)
      expect(response.status).toBe(200)
      const { data, info } = await sharp(Buffer.from(await response.arrayBuffer()))
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true })
      const at = (10 * info.width + 10) * info.channels
      expect([data[at], data[at + 1], data[at + 2]]).toEqual([0x00, 0xaa, 0x00])
    },
  )

  it('reads what a canvas draws from other canvases from their actors: its library, and what it could import', async () => {
    const read = (id: string) => json<Canvas>(ada.get(`/api/canvases/${id}`))
    const workspaceId = (await json<{ id: string }>(ada.post('/api/workspaces', { name: 'Team' }))).id
    const library = await json<Canvas>(ada.post('/api/canvases', { name: 'Design system', workspaceId }))
    expect(library.frameStore).toBe('actor')
    await json(
      ada.post(`/api/canvases/${library.id}/components`, {
        name: 'Button',
        html: '<button class="btn"><span>Start</span></button>',
      }),
    )
    await json(ada.post(`/api/canvases/${library.id}/library/publish`, {}))
    const consumer = await json<Canvas>(ada.post('/api/canvases', { name: 'Landing', workspaceId }))
    const hero = await json<Frame>(
      ada.post(`/api/canvases/${consumer.id}/frames`, {
        name: 'Hero',
        html: '<main><doop-use component="Button"></doop-use></main>',
      }),
    )
    expect(hero.html).toContain('data-doop-instance')
    /* a newer publication, so the consumer has an update waiting */
    await json(ada.patch(`/api/canvases/${library.id}/components/Button`, { find: 'Start', replace: 'Begin' }))
    await json(ada.post(`/api/canvases/${library.id}/library/publish`, {}))
    for (const id of [library.id, consumer.id]) {
      await until(() => contentAgrees(id))
    }

    /* only the consumer is opened: its library's components are read with its own */
    await reboot()
    const status = await json<{ updates: { name: string }[] }>(ada.get(`/api/canvases/${consumer.id}/library`))
    expect(status.updates.map((update) => update.name)).toEqual(['Button'])
    expect((await read(consumer.id)).frames.find((f) => f.id === hero.id)!.html).toContain('>Start</span>')
    /* the list of what it could import reads every canvas this person can open */
    const importable = await json<{ id: string; components: { name: string }[] }[]>(
      ada.get(`/api/canvases/${consumer.id}/component-libraries`),
    )
    expect(importable.find((entry) => entry.id === canvas.id)?.components.map((def) => def.name)).toContain('Badge')
    expect(importable.find((entry) => entry.id === library.id)?.components.map((def) => def.name)).toEqual(['Button'])

    /* only the library is opened: asked which canvases use it, it reads theirs */
    await reboot()
    const asLibrary = await json<{ behind?: { id: string }[] }>(ada.get(`/api/canvases/${library.id}/library`))
    expect(asLibrary.behind?.map((entry) => entry.id)).toEqual([consumer.id])

    /* and neither: the workspace's own page lists its libraries and who uses them */
    await reboot()
    const libraries = await json<{ id: string; usedBy: number; behind: number }[]>(
      ada.get(`/api/workspaces/${workspaceId}/libraries`),
    )
    expect(libraries).toMatchObject([{ id: library.id, usedBy: 1, behind: 1 }])
  })

  it('keeps what a canvas takes up from its library in its actor: the components, their pulls and the tokens they bring', async () => {
    const workspaceId = (await json<{ id: string }>(ada.post('/api/workspaces', { name: 'Kit team' }))).id
    const kit = await json<Canvas>(ada.post('/api/canvases', { name: 'Kit', workspaceId }))
    await json(ada.post(`/api/canvases/${kit.id}/tokens`, { name: '--kit-brand', type: 'color', value: '#0177d3' }))
    await json(
      ada.post(`/api/canvases/${kit.id}/components`, {
        name: 'Chip',
        html: '<span class="chip">Chip</span>',
        css: '.chip { color: var(--kit-brand) }',
      }),
    )
    await json(ada.post(`/api/canvases/${kit.id}/library/publish`, {}))
    const consumer = await json<Canvas>(ada.post('/api/canvases', { name: 'Uses the kit', workspaceId }))
    expect(consumer.frameStore).toBe('actor')
    const actor = actors.CanvasActor.get(consumer.id)
    /* the actor holds the component at the revision memory has, and every named token */
    const holds = async (componentId: string, rev: number, tokens: string[]) => {
      const content = await actor.content()
      const [kept] = await actor.componentsOf([componentId])
      return kept?.def.rev === rev && tokens.every((name) => content.tokens.some((token) => token.name === name))
    }

    /* the import click: the Chip, linked, and the token its CSS names */
    const chip = await json<{ id: string; rev: number }>(
      ada.post(`/api/canvases/${consumer.id}/components/import`, { sourceCanvasId: kit.id, component: 'Chip' }),
    )
    await until(() => holds(chip.id, chip.rev, ['--kit-brand']))

    /* a pull of an update that starts naming another token */
    await json(ada.post(`/api/canvases/${kit.id}/tokens`, { name: '--kit-ink', type: 'color', value: '#111111' }))
    await json(
      ada.patch(`/api/canvases/${kit.id}/components/Chip`, {
        css: '.chip { color: var(--kit-brand); background: var(--kit-ink) }',
      }),
    )
    await json(ada.post(`/api/canvases/${kit.id}/library/publish`, {}))
    const synced = await json<{ updated: boolean; component: { rev: number } }>(
      ada.post(`/api/canvases/${consumer.id}/components/${chip.id}/sync`, {}),
    )
    expect(synced.updated).toBe(true)
    await until(() => holds(chip.id, synced.component.rev, ['--kit-brand', '--kit-ink']))

    /* and update everywhere, one write per canvas */
    await json(ada.patch(`/api/canvases/${kit.id}/components/Chip`, { html: '<span class="chip">Chip 2</span>' }))
    await json(ada.post(`/api/canvases/${kit.id}/library/publish`, {}))
    const report = await json<{ canvases: { canvas_id: string }[] }>(
      ada.post(`/api/canvases/${kit.id}/library/update-consumers`, {}),
    )
    expect(report.canvases.map((entry) => entry.canvas_id)).toEqual([consumer.id])
    const pulled = (await componentsOf(consumer.id)).find((def) => def.id === chip.id)!
    expect(pulled.template).toContain('Chip 2')
    await until(() => holds(chip.id, pulled.rev, ['--kit-brand', '--kit-ink']))
    await until(() => contentAgrees(consumer.id))
  })

  it('keeps a new canvas’s content in its actor from the start, never in Postgres', async () => {
    const plain = await json<Canvas>(ada.post('/api/canvases', { name: 'Copy only' }))
    expect(plain.frameStore).toBe('actor')
    await json(ada.post(`/api/canvases/${plain.id}/tokens`, { name: '--color-ink', type: 'color', value: '#111111' }))
    const actor = actors.CanvasActor.get(plain.id)
    expect((await actor.content()).tokens.map((token) => token.name)).toEqual(['--color-ink'])
    let rows: ContentRows | undefined
    await reboot(() => (rows = contentRows(plain.id)))
    expect(rows).toEqual({ components: 0, revisions: 0, tokens: 0, frameStore: 'actor' })
    const tokens = await json<{ name: string }[]>(ada.get(`/api/canvases/${plain.id}/tokens`))
    expect(tokens.map((token) => token.name)).toEqual(['--color-ink'])
  })

  it('keeps a canvas’s components, their revisions and its tokens in the actor', async () => {
    /* the actor's side alone: the server does not write these yet */
    const actor = actors.CanvasActor.get(`content-${crypto.randomUUID()}`)
    expect(await actor.content()).toMatchObject({ components: [], revisions: [], tokens: [], settings: {} })

    const button = { id: 'c-button', rev: 3, updatedAt: 30, def: { name: 'Button', template: '<button>Buy</button>' } }
    const revision = (rev: number) => ({
      componentId: 'c-button',
      rev,
      snapshot: { rev, template: `<button>${rev}</button>` },
    })
    const page: ActorFrame = {
      id: `f-${crypto.randomUUID()}`,
      canvasId: 'content',
      name: 'Uses it',
      x: 0,
      y: 0,
      width: 100,
      height: 100,
      html: '<doop-use component="c-button" id="abc123"></doop-use>',
      createdAt: 1,
      updatedAt: 1,
      updatedBy: 'Ada',
    }
    /* a frame and the definition it refers to, seeded together */
    const seeded = await actor.seed(
      {
        frames: [page],
        components: [button],
        revisions: [revision(1), revision(2)],
        tokens: [
          { name: '--color-ink', order: 1, updatedAt: 5, token: { type: 'color', value: '#111' } },
          { name: '--radius', order: 0, updatedAt: 5, token: { type: 'radius', value: '8px' } },
        ],
        settings: { tokenThemes: ['dark'] },
      },
      { seedId: 'content', done: true },
    )
    expect(seeded).toMatchObject({ revision: 1 })
    const held = await actor.content()
    /* the index names it with its size; the definition is read by id */
    expect(held.components).toEqual([
      { id: 'c-button', rev: 3, updatedAt: 30, length: JSON.stringify(button.def).length },
    ])
    expect(await actor.componentsOf(['c-button', 'c-gone'])).toEqual([button])
    expect(held.revisions.map((entry) => entry.rev)).toEqual([1, 2])
    expect(held.revisions.every((entry) => entry.length > 0)).toBe(true)
    expect(held.tokens.map((token) => token.name)).toEqual(['--radius', '--color-ink'])
    expect(held.settings).toEqual({ tokenThemes: ['dark'] })
    const key = (rev: number) => ({ componentId: 'c-button', rev })
    /* asked for one by one or together, in the order asked; one that is not kept is left out */
    expect(await actor.revisionsOf([key(2)])).toEqual([revision(2)])
    expect(await actor.revisionsOf([key(2), key(9), key(1)])).toEqual([revision(2), revision(1)])
    expect(await actor.revisionsOf([])).toEqual([])
    expect((await actor.frame(page.id))?.html).toBe(page.html)

    /* a deleted canvas keeps none of it */
    await actor.destroy()
    expect(await actor.content()).toMatchObject({ components: [], revisions: [], tokens: [], settings: {} })
    expect(await actor.frame(page.id)).toBeNull()
  })

  it('sends a deleted frame’s deletion to the actor once', async () => {
    const doomed = await json<Frame>(
      ada.post(`/api/canvases/${canvas.id}/frames`, { name: 'Doomed', html: '<p>x</p>' }),
    )
    await until(async () => (await actorSnapshot()).frames.some((f) => f.id === doomed.id))
    expect((await ada.delete(`/api/frames/${doomed.id}`)).status).toBe(200)
    await until(async () => !(await actorSnapshot()).frames.some((f) => f.id === doomed.id))
    /* every save moves the actor's revision on; a repeating delete would keep moving it */
    const settledAt = (await actorSnapshot()).revision
    await new Promise((resolve) => setTimeout(resolve, 1500))
    expect((await actorSnapshot()).revision).toBe(settledAt)
  })

  it('ends with the server and the actor agreeing when a browser and the server edit one frame at once', async () => {
    const socket = await actorSocket(ada)
    const writes: Promise<unknown>[] = []
    for (let i = 0; i < 15; i++) {
      writes.push(ada.patch(`/api/frames/${frame.id}`, { html: `<p>server ${i}</p>` }))
      writes.push(socket.edit(frame.id, { name: `Browser ${i}`, x: i }).catch(() => undefined))
    }
    await Promise.all(writes)
    socket.close()
    await until(async () => {
      const held = (await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))).frames.find((f) => f.id === frame.id)!
      const stored = (await actorSnapshot()).frames.find((f) => f.id === frame.id)!
      return held.html === stored.html && held.name === stored.name && held.x === stored.x
    })
    /* and a browser edit after the burst still comes through */
    const after = await actorSocket(ada)
    await after.edit(frame.id, { html: '<p>typed in the browser</p>' })
    after.close()
    await until(
      async () =>
        (await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))).frames.find((f) => f.id === frame.id)?.html ===
        '<p>typed in the browser</p>',
    )
  })

  it('keeps every actor frame’s metadata in Postgres, without its HTML', async () => {
    const kept = await json<Frame>(
      ada.post(`/api/canvases/${canvas.id}/frames`, { name: 'Kept', html: '<img src="/a/row.png">' }),
    )
    const gone = await json<Frame>(ada.post(`/api/canvases/${canvas.id}/frames`, { name: 'Gone', html: '<p>x</p>' }))
    /* a browser edit straight to the actor reaches the row through the server */
    const socket = await actorSocket(ada)
    await socket.edit(kept.id, { name: 'Kept, renamed', x: 321 })
    socket.close()
    await until(async () =>
      (await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))).frames.some((f) => f.name === 'Kept, renamed'),
    )
    expect((await ada.delete(`/api/frames/${gone.id}`)).status).toBe(200)
    /* the row write's debounce, and the delete */
    await server.settleWrites()
    await reboot(() => {
      const rows = frameRows(canvas.id)
      expect(rows.find((row) => row.id === kept.id)).toMatchObject({ name: 'Kept, renamed', x: 321, html: '' })
      expect(rows.some((row) => row.id === gone.id)).toBe(false)
      expect(rows.every((row) => row.html === '')).toBe(true)
      expect(assetRefs(kept.id)).toEqual(['row'])
    })
    /* the HTML still comes from the actor */
    const read = await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))
    expect(read.frames.find((f) => f.id === kept.id)?.html).toContain('/a/row.png')
  }, 60_000)

  it('copies an actor canvas with rows for its frames, and their HTML on the copy’s actor', async () => {
    const copy = await json<Canvas>(ada.post(`/api/canvases/${canvas.id}/duplicate`, {}))
    expect(copy.frameStore).toBe('actor')
    const pictured = copy.frames.find((f) => f.name === 'Kept, renamed')!
    await reboot(() => {
      const rows = frameRows(copy.id)
      expect(rows.map((row) => row.name).sort()).toEqual(copy.frames.map((f) => f.name).sort())
      expect(rows.every((row) => row.html === '')).toBe(true)
      /* the asset its copied frame shows stays in use */
      expect(assetRefs(pictured.id)).toEqual(['row'])
    })
    const read = await json<Canvas>(ada.get(`/api/canvases/${copy.id}`))
    expect(read.frames.find((f) => f.name === 'Kept, renamed')?.html).toContain('/a/row.png')
  }, 60_000)

  it('settles missed actor rows on a cold metadata join without loading the documents', async () => {
    const own = await json<Canvas>(ada.post('/api/canvases', { name: 'Cold metadata' }))
    const path = '/api/canvases/' + own.id
    const first = await json<Frame>(ada.post(path + '/frames', { name: 'First', html: '<b>one</b>' }))
    const other = await json<Frame>(
      ada.post(path + '/frames', { name: 'Remote', x: 356, html: '<img src="/a/missed.png">' }),
    )
    await reboot(() =>
      dbScript(`
      await db.delete(t.frames).where(eq(t.frames.id, ${JSON.stringify(first.id)}))
      await db.update(t.frames).set({name:'Behind', updatedAt: 2}).where(eq(t.frames.id, ${JSON.stringify(other.id)}))
      await db.delete(t.assetRefs).where(eq(t.assetRefs.frameId, ${JSON.stringify(other.id)}))
      await db.insert(t.frames).values({id:'extra', canvasId: ${JSON.stringify(own.id)}, name:'Gone',
        x:0,y:0,width:10,height:10,html:'',createdAt:1,updatedAt:1,updatedBy:'test'})
    `),
    )
    const room = await joinRoom(ada, own.id, { frameViews: { mode: 'composed', version: 1, ifEnabled: true } })
    try {
      const init = room.messages.find((m) => m.type === 'init')!
      expect(init.canvas.frames.map((f) => f.id).sort()).toEqual([first.id, other.id].sort())
      expect(init.canvas.frames.find((f) => f.id === other.id)).toMatchObject({
        name: 'Remote',
        x: 356,
        updatedAt: other.updatedAt,
      })
      expect(init.canvas.frames.some((f) => 'html' in f)).toBe(false)
      expect(await actorStats()).toMatchObject({ open: 1, htmlChars: 0 })
      const page = await json<{ views: { html: string }[] }>(ada.get(path + '/frame-views?frameId=' + first.id))
      expect(page.views[0]!.html).toContain('<b>one</b>')
      expect((await actorStats()).htmlChars).toBeLessThan(first.html.length + other.html.length)
      const all = await json<Canvas>(ada.get(path))
      expect(all.frames.find((f) => f.id === other.id)?.html).toContain('/a/missed.png')
    } finally {
      room.close()
    }
    await reboot(() => {
      expect(
        frameRows(own.id)
          .map((row) => row.name)
          .sort(),
      ).toEqual(['First', 'Remote'])
      expect(assetRefs(other.id)).toEqual(['missed'])
      // Simulate a crash after the metadata transaction, before asset repair.
      dbScript(`
        await db.update(t.frames).set({assetRefsPending:true}).where(eq(t.frames.id, ${JSON.stringify(other.id)}))
        await db.delete(t.assetRefs).where(eq(t.assetRefs.frameId, ${JSON.stringify(other.id)}))
      `)
    })
    const resumed = await joinRoom(ada, own.id, { frameViews: { mode: 'composed', version: 1, ifEnabled: true } })
    try {
      expect(await actorStats()).toMatchObject({ open: 1, htmlChars: 0 })
      await json<Canvas>(ada.get(path))
    } finally {
      resumed.close()
    }
    await reboot(() => {
      expect(assetRefs(other.id)).toEqual(['missed'])
      dbScript(`
        const [row] = await db.select().from(t.frames).where(eq(t.frames.id, ${JSON.stringify(other.id)}))
        if(row.assetRefsPending)throw new Error('pending repair not cleared')
      `)
    })
  }, 120_000)

  it('aligns an actor canvas’s rows with its actor when it loads: missing ones written, stray ones dropped', async () => {
    const ids = (await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))).frames.map((f) => f.id).sort()
    /* as a canvas made before actor frames had rows, plus a row for a frame the actor never got */
    await reboot(() =>
      dbScript(`
        await db.delete(t.frames).where(eq(t.frames.canvasId, ${JSON.stringify(canvas.id)}))
        await db.insert(t.frames).values({ id: 'strayframe', canvasId: ${JSON.stringify(canvas.id)}, name: 'Stray',
          x: 0, y: 0, width: 10, height: 10, html: '', createdAt: 1, updatedAt: 1, updatedBy: 'test' })
      `),
    )
    /* boot read no actor: the canvas loads, from its actor, only when something opens it */
    const loaded = await loadedCanvases()
    const read = await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))
    expect(await loadedCanvases()).toBe(loaded + 1)
    expect(read.frames.map((f) => f.id).sort()).toEqual(ids)
    await reboot(() =>
      expect(
        frameRows(canvas.id)
          .map((row) => row.id)
          .sort(),
      ).toEqual(ids),
    )
  }, 60_000)

  it('drops a deleted canvas’s asset refs', async () => {
    const doomed = await json<Canvas>(ada.post('/api/canvases', { name: 'Doomed' }))
    const pictured = await json<Frame>(
      ada.post(`/api/canvases/${doomed.id}/frames`, { name: 'Pictured', html: '<img src="/a/kept.png">' }),
    )
    await server.settleWrites()
    await reboot(() => expect(assetRefs(pictured.id)).toEqual(['kept']))
    /* a browser edit leaves its refs to be written after a debounce; the canvas goes first */
    const socket = await actorSocket(ada, doomed.id)
    await socket.edit(pictured.id, { html: '<img src="/a/pending.png">' })
    socket.close()
    await until(async () =>
      (await json<Canvas>(ada.get(`/api/canvases/${doomed.id}`))).frames.some((f) => f.html.includes('pending')),
    )
    expect((await ada.delete(`/api/canvases/${doomed.id}`)).status).toBe(200)
    await server.settleWrites()
    await reboot(() => expect(assetRefs(pictured.id)).toEqual([]))
  }, 60_000)

  it('keeps a frame’s rotation on the actor, and drops an idle actor canvas until it is used again', async () => {
    await json(ada.patch(`/api/frames/${frame.id}`, { rotation: 15 }))
    await until(async () => (await actorSnapshot()).frames.find((f) => f.id === frame.id)?.rotation === 15)
    /* a short idle time: the sweep drops idle canvases' HTML within seconds, actor canvases' too */
    await reboot(undefined, { CANVAS_IDLE_MS: '1500' })
    await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))
    await new Promise((resolve) => setTimeout(resolve, 4000))
    const idle = await loadedCanvases()
    const read = await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))
    expect(await loadedCanvases()).toBe(idle + 1)
    expect(read.frames.find((f) => f.id === frame.id)).toMatchObject({
      html: '<p>typed in the browser</p>',
      rotation: 15,
    })
    /* an HTML edit after the canvas went idle again, from a browser in its room (which keeps it
       in memory, as an editing browser does): the canvas is loaded again and follows its actor,
       so the edit is taken in as a design change and history files the state it replaced */
    const versions = async () => (await json<FrameVersionInfo[]>(ada.get(`/api/frames/${frame.id}/versions`))).length
    const before = await versions()
    await new Promise((resolve) => setTimeout(resolve, 3000))
    const room = await joinRoom(ada)
    const socket = await actorSocket(ada)
    await socket.edit(frame.id, { html: '<p>edited while idle</p>' })
    await until(
      async () =>
        (await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))).frames.find((f) => f.id === frame.id)?.html ===
        '<p>edited while idle</p>',
    )
    await until(async () => (await versions()) > before)
    await socket.edit(frame.id, { html: '<p>typed in the browser</p>' })
    socket.close()
    room.close()
    await until(
      async () =>
        (await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))).frames.find((f) => f.id === frame.id)?.html ===
        '<p>typed in the browser</p>',
    )
  }, 60_000)

  it('drops an idle actor canvas from memory whole, and reads it back from its actor when it opens', async () => {
    const left = await json<Canvas>(ada.post('/api/canvases', { name: 'Left alone' }))
    await json(ada.post(`/api/canvases/${left.id}/tokens`, { name: '--ink', type: 'color', value: '#123456' }))
    expect(
      (await ada.post(`/api/canvases/${left.id}/components`, { name: 'Tag', html: '<span class="tag">tag</span>' }))
        .status,
    ).toBe(200)
    const card = await json<Frame>(
      ada.post(`/api/canvases/${left.id}/frames`, {
        name: 'Card',
        html: '<main><doop-use component="Tag"></doop-use></main>',
      }),
    )
    /* boot reads no actor canvas; one opened and left alone leaves memory whole */
    await reboot(undefined, { CANVAS_IDLE_MS: '1500' })
    expect((await actorStats()).canvases).toBe(0)
    await json<Canvas>(ada.get(`/api/canvases/${left.id}`))
    expect((await actorStats()).canvases).toBe(1)
    await until(async () => (await actorStats()).canvases === 0)
    /* a change to the font library it designs with skips it while it is out of memory (its
       settings are sent again when it opens) */
    const font = await ada.req('/api/fonts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream', 'X-File-Name': 'LeftSans.ttf' },
      body: new Uint8Array(ttf({ family: 'Left Sans' })),
    })
    expect(font.status).toBe(200)

    /* opened again: its frames, components and tokens are back */
    const read = await json<Canvas>(ada.get(`/api/canvases/${left.id}`))
    expect(read.frames.find((f) => f.id === card.id)?.html).toContain('class="tag"')
    expect(read.components?.map((def) => def.name)).toEqual(['Tag'])
    expect(await (await ada.get(`/api/canvases/${left.id}/tokens?format=css`)).text()).toContain('--ink')

    /* and its writes still go to its actor */
    await json(ada.patch(`/api/frames/${card.id}`, { html: '<p>written after it came back</p>' }))
    await until(
      async () =>
        (await actorSnapshot(left.id)).frames.find((f) => f.id === card.id)?.html ===
        '<p>written after it came back</p>',
    )
  }, 60_000)

  it('closes a banned account’s actor socket', async () => {
    await reboot(undefined, { ADMIN_EMAILS: 'ada@example.com' })
    await json(ada.post(`/api/canvases/${canvas.id}/members`, { email: 'bob@example.com' }))
    const socket = await actorSocket(bob)
    const members = await json<{ userId: string; name: string }[]>(ada.get(`/api/canvases/${canvas.id}/members`))
    const bobId = members.find((member) => member.name === 'Bob')!.userId
    expect((await ada.post('/api/auth/admin/ban-user', { userId: bobId })).status).toBe(200)
    await socket.closed
  })

  it('loads the canvas’s frames from its actor after a restart, when it is opened', async () => {
    await reboot()
    const loaded = await loadedCanvases()
    const read = await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))
    expect(read.frameStore).toBe('actor')
    expect(read.frames.find((f) => f.id === frame.id)?.html).toBe('<p>typed in the browser</p>')
    expect(await loadedCanvases()).toBe(loaded + 1)
  })

  it('stores only hosted URLs after a browser edit falls back to the API and refuses inline chunks', async () => {
    const page = await json<Canvas>(ada.post('/api/canvases', { name: 'Inline files' }))
    const original = await json<Frame>(ada.post(`/api/canvases/${page.id}/frames`, { name: 'Photo', html: '<main/>' }))
    const path = '/api/frames/' + original.id
    const html = '<img src="data:image/png;base64,iVBORw0KGgo=">'
    const saved = await json<Frame>(
      ada.patch(path, { html, requestId: crypto.randomUUID(), expectedUpdatedAt: original.updatedAt }),
    )
    expect(saved.html).toContain('/a/')
    expect(saved.html).not.toContain('base64')
    expect((await ada.post(path + '/append', { start: true, html_chunk: html })).status).toBe(422)
    const [stored] = await actors.CanvasActor.get(page.id).frames([original.id])
    expect(stored?.html).toBe(saved.html)
  })

  it('loads a canvas larger than one read from its index and batches of frames', async () => {
    const big = await json<Canvas>(ada.post('/api/canvases', { name: 'Large' }))
    /* three frames of 1.8M characters: more than one 4M read, so the load takes two */
    const made: Frame[] = []
    for (const name of ['One', 'Two', 'Three']) {
      const html = `<div>${name}${'a '.repeat(900_000)}</div>`
      made.push(await json<Frame>(ada.post(`/api/canvases/${big.id}/frames`, { name, html })))
    }
    await until(async () => (await actors.CanvasActor.get(big.id).index()).frames.length === 3)

    /* a socket opens on the index, never on every frame whole */
    const socket = await actorSocket(ada, big.id)
    await until(() => socket.messages.some((m) => (m as Answer).type === 'frames-index'))
    const index = socket.messages.find((m) => (m as Answer).type === 'frames-index') as FramesIndex
    socket.close()
    expect(index.frames.map((entry) => entry.id).sort()).toEqual(made.map((f) => f.id).sort())
    expect(index.frames.every((entry) => entry.htmlLength > 1_800_000)).toBe(true)

    await reboot()
    const read = await json<Canvas>(ada.get(`/api/canvases/${big.id}`))
    for (const frame of made) {
      expect(read.frames.find((f) => f.id === frame.id)?.html.length).toBe(frame.html.length)
    }
  }, 120_000)

  it('sizes frames by the bytes their HTML is stored in, never below its length', async () => {
    const html = '<p>Café crème, 日本語 🚀</p>'
    const made = await json<Frame>(ada.post(`/api/canvases/${canvas.id}/frames`, { name: 'Accents', html }))
    const actor = actors.CanvasActor.get(canvas.id)
    await until(async () => !!(await actor.frame(made.id)))
    const stored = (await actor.frame(made.id))?.html ?? ''
    const entry = (await actor.index()).frames.find((e) => e.id === made.id)
    /* octet_length: the UTF-8 bytes SQLite keeps, read without loading the HTML */
    expect(entry?.htmlLength).toBe(Buffer.byteLength(stored))
    expect(entry?.htmlLength).toBeGreaterThan(stored.length)
    /* a rendered read sized by it still answers the frame */
    expect((await actor.renderedFrames([made.id])).frames.map((f) => f.html)).toEqual([stored])
  })

  it('loads an actor canvas one page at a time, and takes in browser edits on the page it read', async () => {
    const paged = await json<Canvas>(ada.post('/api/canvases', { name: 'Paged' }))
    const home = paged.pages![0]!
    const other = { id: 'other', name: 'Other' }
    await json(ada.put(`/api/canvases/${paged.id}/pages`, { pages: [home, other], expectedPages: paged.pages }))
    const onHome = await json<Frame>(ada.post(`/api/canvases/${paged.id}/frames`, { name: 'Home', html: '<p>h</p>' }))
    const onOther = await json<Frame>(
      ada.post(`/api/canvases/${paged.id}/frames`, { name: 'Other', pageId: other.id, html: '<p>o</p>' }),
    )
    await until(async () => (await actors.CanvasActor.get(paged.id).index()).frames.length === 2)

    await reboot()
    const room = await joinRoom(ada, paged.id, { pagesOnDemand: true, pageId: other.id })
    const init = room.messages.find((m) => m.type === 'init') as Extract<ServerMessage, { type: 'init' }>
    expect(init.loadedPageIds).toEqual([other.id])
    const sent = Object.fromEntries(init.canvas.frames.map((f) => [f.id, f.html]))
    expect(sent).toEqual({ [onHome.id]: undefined, [onOther.id]: '<p>o</p>' })
    expect(await pagesInMemory()).toBe(1)
    /* /healthz/store counts it as an actor canvas, open */
    expect(await actorStats()).toMatchObject({ loaded: 1, pages: 1, open: 1 })
    expect((await actorStats()).htmlChars).toBeGreaterThan(0)

    /* the browser's edit to a frame on the page it shows comes back through the room */
    const socket = await actorSocket(ada, paged.id, onOther.id)
    await socket.edit(onOther.id, { html: '<p>o, typed</p>' })
    socket.close()
    await until(() =>
      room.messages.some(
        (m) => m.type === 'frame:updated' && m.frame.id === onOther.id && m.frame.html === '<p>o, typed</p>',
      ),
    )

    /* the other page is read from the actor when the browser opens it */
    room.send({ type: 'page:load', pageId: home.id })
    await until(() => room.messages.some((m) => m.type === 'page:frames'))
    const page = room.messages.find((m) => m.type === 'page:frames') as Extract<ServerMessage, { type: 'page:frames' }>
    expect(page.frames.map((f) => [f.id, f.html])).toEqual([[onHome.id, '<p>h</p>']])
    expect(await pagesInMemory()).toBe(2)
    room.close()
  }, 60_000)

  it('tells a browser when a page it read leaves memory, and takes in its edits there like any other', async () => {
    const paged = await json<Canvas>(ada.post('/api/canvases', { name: 'Paged, dropped' }))
    await json(ada.post(`/api/canvases/${paged.id}/tokens`, { name: '--brand', type: 'color', value: '#ff0000' }))
    const home = paged.pages![0]!
    const other = { id: 'other', name: 'Other' }
    await json(ada.put(`/api/canvases/${paged.id}/pages`, { pages: [home, other], expectedPages: paged.pages }))
    await json<Frame>(ada.post(`/api/canvases/${paged.id}/frames`, { name: 'Home', html: '<p>h</p>' }))
    const onOther = await json<Frame>(
      ada.post(`/api/canvases/${paged.id}/frames`, { name: 'Other', pageId: other.id, html: '<p>o</p>' }),
    )

    await reboot(undefined, { CANVAS_IDLE_MS: '1500' })
    const room = await joinRoom(ada, paged.id, { pagesOnDemand: true, pageId: home.id })
    room.send({ type: 'page:load', pageId: other.id })
    await until(() => room.messages.some((m) => m.type === 'page:frames' && m.pageId === other.id))
    /* the browser's actor socket outlives the page: it asks for no new ticket on the way back */
    const socket = await actorSocket(ada, paged.id, onOther.id)

    /* the browser shows the first page only: the second goes idle and leaves memory, and it is told */
    room.send({ type: 'pages:shown', pageIds: [home.id] })
    await until(() => room.messages.some((m) => m.type === 'page:dropped' && m.pageId === other.id))

    /* an edit there before the browser read the page again is taken in as any
       edit: the room, activity, and the server's passes over its HTML */
    const mark = room.messages.length
    await socket.edit(onOther.id, {
      html: '<p style="color: var(--brand)">o, typed after the drop</p>',
      name: 'Other, renamed',
    })
    await until(() =>
      room.messages
        .slice(mark)
        .some((m) => m.type === 'frame:updated' && m.frame.id === onOther.id && m.frame.name === 'Other, renamed'),
    )
    await until(() =>
      room.messages
        .slice(mark)
        .some((m) => m.type === 'activity' && m.item.message.includes('updated the design of “Other, renamed”')),
    )
    const read = await json<Canvas>(ada.get(`/api/canvases/${paged.id}`))
    const html = read.frames.find((f) => f.id === onOther.id)?.html
    expect(html).toContain('o, typed after the drop')
    expect(html).toContain('data-doop-tokens')
    socket.close()
    room.close()
    await reboot()
  }, 60_000)

  it('takes in an edit made on a page out of memory while the server was not following the actor', async () => {
    const paged = await json<Canvas>(ada.post('/api/canvases', { name: 'Paged, missed' }))
    const home = paged.pages![0]!
    const other = { id: 'other', name: 'Other' }
    await json(ada.put(`/api/canvases/${paged.id}/pages`, { pages: [home, other], expectedPages: paged.pages }))
    await json<Frame>(ada.post(`/api/canvases/${paged.id}/frames`, { name: 'Home', html: '<p>h</p>' }))
    const onOther = await json<Frame>(
      ada.post(`/api/canvases/${paged.id}/frames`, { name: 'Other', pageId: other.id, html: '<p>o</p>' }),
    )
    await json(ada.post(`/api/canvases/${paged.id}/members`, { email: 'bob@example.com' }))
    const members = await json<{ userId: string; name: string }[]>(ada.get(`/api/canvases/${paged.id}/members`))
    const bobId = members.find((member) => member.name === 'Bob')!.userId

    await reboot(undefined, { CANVAS_IDLE_MS: '1500', ADMIN_EMAILS: 'ada@example.com' })
    const room = await joinRoom(ada, paged.id, { pagesOnDemand: true, pageId: home.id })
    room.send({ type: 'page:load', pageId: other.id })
    await until(() => room.messages.some((m) => m.type === 'page:frames' && m.pageId === other.id))
    await until(() => room.messages.some((m) => m.type === 'page:dropped' && m.pageId === other.id))

    /* an access change closes every socket on the actor, the server's too (a ban
       touches no canvas route, so nothing reads the page back first); the server
       reconnects after a second, and a browser edits the frame meanwhile */
    const actor = actors.CanvasActor.get(paged.id)
    const version = await actor.accessVersion()
    expect((await ada.post('/api/auth/admin/ban-user', { userId: bobId })).status).toBe(200)
    await until(async () => (await actor.accessVersion()) > version)
    const grant = await actors.CanvasActor.prepareWebsocket({
      actorId: paged.id,
      metadata: {
        by: { name: 'Ada', kind: 'user', color: '#f00' },
        readOnly: false,
        accessVersion: await actor.accessVersion(),
      },
    })
    const mark = room.messages.length
    const socket = await openActorSocket(grant.websocketUrl)
    await socket.edit(onOther.id, { name: 'Other, renamed' })
    socket.close()

    /* the server's index on reconnecting shows the actor ahead of memory (the canvas is claimed
       for its actor, so the edit was committed there as a command): memory is read again from it
       and the room hears the frame. A commit missed while the server was not following comes in
       as an update by nobody in particular, with no activity line */
    await until(() =>
      room.messages
        .slice(mark)
        .some((m) => m.type === 'frame:updated' && m.frame.id === onOther.id && m.frame.name === 'Other, renamed'),
    )
    room.close()
    const read = await json<Canvas>(ada.get(`/api/canvases/${paged.id}`))
    expect(read.frames.find((f) => f.id === onOther.id)).toMatchObject({ name: 'Other, renamed', html: '<p>o</p>' })
    expect((await ada.post('/api/auth/admin/unban-user', { userId: bobId })).status).toBe(200)
    bob = new Client(server)
    expect(
      (await bob.post('/api/auth/sign-in/email', { email: 'bob@example.com', password: 'password12345' })).status,
    ).toBe(200)
    await reboot()
  }, 60_000)

  it('opens every socket on the index', async () => {
    const actor = actors.CanvasActor.get(canvas.id)
    const grant = await actors.CanvasActor.prepareWebsocket({
      actorId: canvas.id,
      metadata: {
        by: { name: 'Doop', kind: 'user', color: '#9c9b99' },
        readOnly: true,
        accessVersion: await actor.accessVersion(),
      },
    })
    const socket = new WebSocket(grant.websocketUrl)
    const messages: Answer[] = []
    socket.on('message', (data) => messages.push(JSON.parse(String(data)) as Answer))
    socket.on('error', () => {})
    await new Promise<void>((resolve) => socket.once('open', () => resolve()))
    /* Durable Actors’ own messages (its state) come and go; ours are the frames ones */
    const ours = () => messages.filter((m) => m.type.startsWith('frames-')).map((m) => m.type)
    await until(() => ours().length > 0)
    expect(ours()).toEqual(['frames-index'])
    socket.close()
  })

  it('closes a join whose canvas cannot be read, so the browser retries instead of showing it empty', async () => {
    /* an actor service that refuses every connection */
    await reboot(undefined, { DURABLE_ACTORS_CONTROL_PLANE_URL: 'http://127.0.0.1:9/v1/projects/local/actors' })
    const socket = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { Cookie: ada.header() } })
    const messages: ServerMessage[] = []
    socket.on('message', (data) => messages.push(JSON.parse(String(data)) as ServerMessage))
    socket.on('error', () => {})
    const closed = new Promise<number>((resolve) => socket.once('close', (code) => resolve(code)))
    await new Promise<void>((resolve) => socket.once('open', () => resolve()))
    socket.send(JSON.stringify({ type: 'join', canvasId: canvas.id, clientId: 'room', name: 'Room', kind: 'user' }))
    expect(await closed).toBe(1011)
    expect(messages.some((m) => m.type === 'init')).toBe(false)
    await reboot()
  }, 60_000)

  it('moves the canvas back to Postgres with `flags move-back`', async () => {
    const before = await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))
    expect(before.frameStore).toBe('actor')
    const tokens = () => json<unknown>(ada.get(`/api/canvases/${canvas.id}/tokens`))
    const tokensBefore = await tokens()
    await until(() => contentAgrees(canvas.id))
    let rows: ContentRows | undefined
    await reboot(() => {
      flags('move-back', 'ada@example.com')
      rows = contentRows(canvas.id)
    })
    /* its components, their revisions and its tokens are rows again, and the mark is gone */
    expect(rows).toMatchObject({ components: before.components!.length, frameStore: null })
    expect(rows!.revisions).toBeGreaterThan(0)
    expect(rows!.tokens).toBeGreaterThan(0)
    const read = await json<Canvas>(ada.get(`/api/canvases/${canvas.id}`))
    expect(read.frameStore).toBeUndefined()
    expect(byName(read.components)).toEqual(byName(before.components))
    expect(await tokens()).toEqual(tokensBefore)
    /* a frame that was stored as references still renders from them */
    const page = read.frames.find((f) => f.name === 'Uses a badge')!
    expect(page.html).toContain('data-doop-instance')
    expect(page.html).toContain('badge fresher')
    expect(read.frames.find((f) => f.id === frame.id)?.html).toBe('<p>typed in the browser</p>')
    /* and what Ada makes now is an ordinary canvas */
    expect((await json<Canvas>(ada.post('/api/canvases', { name: 'After' }))).frameStore).toBeUndefined()
  })

  it('keeps first canvases in Postgres until an administrator opts in', async () => {
    const cleo = await new Client(server).signUp('plain-first@example.com', 'Cleo')
    const [listed] = await json<{ id: string }[]>(cleo.get('/api/canvases'))
    const first = await json<Canvas>(cleo.get('/api/canvases/' + listed!.id))
    expect(first.frameStore).toBeUndefined()
  })

  it('gives the flag to new signups while fewer accounts than the cap have it, first canvas included', async () => {
    /* move-back took Ada off, so nobody has it: room for one */
    await reboot(undefined, { CANVAS_ACTORS_SIGNUP_CAP: '1' })
    const firstCanvas = async (client: Client) => {
      const [listed] = await json<{ id: string }[]>(client.get('/api/canvases'))
      return json<Canvas>(client.get(`/api/canvases/${listed!.id}`))
    }
    /* at the same moment: the cap still lets exactly one in */
    const [cleo, dan] = await Promise.all([
      new Client(server).signUp('cleo@example.com', 'Cleo'),
      new Client(server).signUp('dan@example.com', 'Dan'),
    ])
    const stores = [(await firstCanvas(cleo)).frameStore, (await firstCanvas(dan)).frameStore]
    expect(stores.filter((store) => store === 'actor')).toHaveLength(1)
    expect(stores.filter((store) => store === undefined)).toHaveLength(1)
  })

  it('closes a deleted owner’s actor socket on a canvas they shared, from before a restart', async () => {
    await new Client(server).signUp('eve@example.com', 'Eve')
    await reboot(() => flags('enable', 'canvas-actors', 'eve@example.com'))
    const signIn = async () => {
      const client = new Client(server)
      expect(
        (await client.post('/api/auth/sign-in/email', { email: 'eve@example.com', password: 'password12345' })).status,
      ).toBe(200)
      return client
    }
    let owner = await signIn()
    const shared = await json<Canvas>(owner.post('/api/canvases', { name: 'Eve’s' }))
    expect(shared.frameStore).toBe('actor')
    /* shared with Ada, so deleting Eve leaves the canvas in place */
    await json(owner.post(`/api/canvases/${shared.id}/members`, { email: 'ada@example.com' }))
    const socket = await actorSocket(owner, shared.id)
    /* a restart forgets the tickets it gave; the socket, on the actor runtime, stays open */
    await reboot()
    owner = await signIn()
    expect((await owner.post('/api/auth/delete-user', { password: 'password12345' })).status).toBe(200)
    await socket.closed
  }, 60_000)

  /** Stop the server, run `between` against its database, start it again on the same one. */
  async function reboot(between?: () => unknown, env: Record<string, string> = {}) {
    const { dataDir } = server
    const cookies = [new Map(ada.cookies), new Map(bob.cookies)] as const
    await server.stop({ keepData: true })
    await between?.()
    server = await startServer(env, dataDir)
    ada = new Client(server)
    ada.cookies = cookies[0]
    bob = new Client(server)
    bob.cookies = cookies[1]
  }

  /** `bun run flags …` against the stopped server's PGlite. */
  function flags(...args: string[]) {
    runScript(path.join(ROOT, 'scripts', 'feature-flags.ts'), args)
  }

  /** The assets asset_refs ties to a frame, read from the stopped server's PGlite. */
  function assetRefs(frameId: string): string[] {
    const script = path.join(server.dataDir, 'asset-refs.mts')
    writeFileSync(
      script,
      [
        `import { db, initDb } from ${JSON.stringify(path.join(ROOT, 'server', 'db', 'index.ts'))}`,
        `import { assetRefs } from ${JSON.stringify(path.join(ROOT, 'server', 'db', 'schema.ts'))}`,
        'await initDb()',
        'const rows = await db.select().from(assetRefs)',
        `const ids = rows.filter((row) => row.frameId === ${JSON.stringify(frameId)}).map((row) => row.assetId)`,
        'console.log(JSON.stringify(ids))',
        'process.exit()',
      ].join('\n'),
    )
    return JSON.parse(runScript(script).trim().split('\n').at(-1)!) as string[]
  }

  /** What the rows of a canvas's frames say of them, read from the stopped server's PGlite: is it
   *  true of the frame's version, its length, and the components it places. */
  function frameUses(canvasId: string) {
    return JSON.parse(
      dbScript(`
        const uses = {}
        for (const row of await db.select().from(t.frames).where(eq(t.frames.canvasId, ${JSON.stringify(canvasId)}))) {
          const refs = await db.select().from(t.componentRefs).where(eq(t.componentRefs.frameId, row.id))
          const placed = Object.fromEntries(refs.map((ref) => [ref.componentId, ref.placed]))
          uses[row.id] = { known: row.outlineAt === row.updatedAt, length: row.htmlLength, placed }
        }
        console.log(JSON.stringify(uses))
      `),
    ) as Record<string, { known: boolean; length: number | null; placed: Record<string, number> }>
  }

  /** The canvas's components, as the server holds them in memory. */
  async function componentsOf(canvasId: string) {
    return (await json<Canvas>(ada.get(`/api/canvases/${canvasId}`))).components ?? []
  }

  /** Does the canvas's actor keep each of its components as memory holds it? */
  async function contentAgrees(canvasId: string): Promise<boolean> {
    const defs = await componentsOf(canvasId)
    const held = (await actors.CanvasActor.get(canvasId).content()).components
    return (
      defs.length > 0 &&
      defs.length === held.length &&
      defs.every((def) =>
        held.some((kept) => kept.id === def.id && kept.rev === def.rev && kept.updatedAt === def.updatedAt),
      )
    )
  }

  /** How many rows Postgres keeps of a canvas's components, their revisions and its tokens,
   *  and where it says they live, read from the stopped server's PGlite. */
  function contentRows(canvasId: string): ContentRows {
    const id = JSON.stringify(canvasId)
    return JSON.parse(
      dbScript(`
        const [canvas] = await db.select().from(t.canvases).where(eq(t.canvases.id, ${id}))
        const components = await db.select().from(t.components).where(eq(t.components.canvasId, ${id}))
        const revisions = await db.select().from(t.componentRevisions).where(eq(t.componentRevisions.canvasId, ${id}))
        const tokens = await db.select().from(t.designTokens).where(eq(t.designTokens.canvasId, ${id}))
        console.log(JSON.stringify({
          components: components.length,
          revisions: revisions.length,
          tokens: tokens.length,
          frameStore: canvas?.frameStore ?? null,
        }))
      `),
    ) as ContentRows
  }

  /** The frames rows of a canvas, read from the stopped server's PGlite. */
  function frameRows(canvasId: string): { id: string; name: string; x: number; html: string }[] {
    return JSON.parse(
      dbScript(`
        const rows = await db.select().from(t.frames).where(eq(t.frames.canvasId, ${JSON.stringify(canvasId)}))
        console.log(JSON.stringify(rows))
      `),
    ) as { id: string; name: string; x: number; html: string }[]
  }

  /** Run `body` against the stopped server's PGlite, with `db`, `t` (the schema) and
   *  drizzle's `eq` in scope; returns the last line it prints. */
  function dbScript(body: string): string {
    const script = path.join(server.dataDir, 'db-script.mts')
    writeFileSync(
      script,
      [
        /* by path: the script runs from the data directory, outside the repo's node_modules */
        `import { eq } from ${JSON.stringify(path.join(ROOT, 'node_modules', 'drizzle-orm', 'index.js'))}`,
        `import { db, initDb } from ${JSON.stringify(path.join(ROOT, 'server', 'db', 'index.ts'))}`,
        `import * as t from ${JSON.stringify(path.join(ROOT, 'server', 'db', 'schema.ts'))}`,
        'await initDb()',
        body,
        'process.exit()',
      ].join('\n'),
    )
    return runScript(script).trim().split('\n').at(-1) ?? ''
  }

  function runScript(script: string, args: string[] = []): string {
    const run = spawnSync(process.execPath, [script, ...args], {
      cwd: server.dataDir,
      env: { ...process.env, DATABASE_URL: '' },
      encoding: 'utf8',
    })
    if (run.status !== 0) throw new Error(`${path.basename(script)} ${args.join(' ')} failed: ${run.stderr}`)
    return run.stdout
  }

  /** A browser's socket on the canvas's actor; `frameId` is the frame its first edit is for. */
  async function actorSocket(client: Client, canvasId = canvas.id, frameId?: string) {
    const query = frameId ? `?frameId=${encodeURIComponent(frameId)}` : ''
    const ticket = await json<{ websocketUrl: string }>(client.get(`/api/canvases/${canvasId}/actor${query}`))
    return openActorSocket(ticket.websocketUrl)
  }

  /** A socket on a canvas's actor from a ticket, with `edit` answered as a browser's is. */
  async function openActorSocket(websocketUrl: string) {
    const socket = new WebSocket(websocketUrl)
    const messages: unknown[] = []
    socket.on('message', (data) => messages.push(JSON.parse(String(data))))
    socket.on('error', () => {})
    const closed = new Promise<void>((resolve) => socket.once('close', () => resolve()))
    await new Promise<void>((resolve) => socket.once('open', () => resolve()))
    return {
      messages,
      closed,
      async edit(frameId: string, patch: Partial<ActorFrame>): Promise<ActorFrame> {
        /* the actor runs the edit as a command and answers `edited`. Until the server has handed
           it its settings it answers `unconfigured`, and a browser waits a moment
           and sends again */
        for (let attempt = 0; ; attempt++) {
          const requestId = crypto.randomUUID()
          socket.send(JSON.stringify({ type: 'edit', frameId, patch, requestId }))
          let answer: { frame?: ActorFrame; error?: string; code?: string } | undefined
          await until(() => {
            for (const message of messages as Answer[]) {
              if (message.requestId !== requestId) continue
              if (message.type === 'error') answer = { error: message.message, code: message.code }
              if (message.type === 'edited') answer = { frame: message.frame as ActorFrame }
            }
            return !!answer
          })
          if (answer?.code === 'unconfigured' && attempt < 100) {
            await new Promise((resolve) => setTimeout(resolve, 100))
            continue
          }
          if (answer?.error) throw new Error(answer.error)
          return answer!.frame!
        }
      },
      close: () => socket.close(),
    }
  }

  /** canvases with frame HTML in memory, as /healthz/store reports it */
  async function loadedCanvases(): Promise<number> {
    return ((await (await fetch(`${server.base}/healthz/store`)).json()) as { loaded: number }).loaded
  }

  /** pages with frame HTML in memory, as /healthz/store reports it */
  async function pagesInMemory(): Promise<number> {
    return ((await (await fetch(`${server.base}/healthz/store`)).json()) as { pages: number }).pages
  }

  /** the actor canvases' counts, as /healthz/store reports them */
  async function actorStats(): Promise<Record<string, number>> {
    const stats = (await (await fetch(`${server.base}/healthz/store`)).json()) as {
      byStore: { actor: Record<string, number> }
    }
    return stats.byStore.actor
  }

  /** Every frame the canvas's actor holds, read the way the server loads it: the index, then the frames. */
  async function actorSnapshot(canvasId = canvas.id): Promise<{ revision: number; frames: ActorFrame[] }> {
    const actor = actors.CanvasActor.get(canvasId)
    const index = await actor.index()
    return { revision: index.revision, frames: await actor.frames(index.frames.map((entry) => entry.id)) }
  }

  /** A browser in the canvas's room; `opening` is the page or frame its URL names. */
  async function joinRoom(
    client: Client,
    canvasId = canvas.id,
    opening: {
      pagesOnDemand?: boolean
      pageId?: string
      frameViews?: { mode: 'composed'; version: 1; ifEnabled: true }
    } = {},
  ) {
    const socket = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { Cookie: client.header() } })
    const messages: ServerMessage[] = []
    socket.on('message', (data) => messages.push(JSON.parse(String(data)) as ServerMessage))
    socket.on('error', () => {})
    await new Promise<void>((resolve) => socket.once('open', () => resolve()))
    socket.send(JSON.stringify({ type: 'join', canvasId, clientId: 'room', name: 'Room', kind: 'user', ...opening }))
    await until(() => messages.some((m) => m.type === 'init'))
    return { messages, send: (message: unknown) => socket.send(JSON.stringify(message)), close: () => socket.close() }
  }
})

type ContentRows = { components: number; revisions: number; tokens: number; frameStore: string | null }

/** Components in one order: a canvas read from its actor lists them by name. */
function byName<Def extends { name: string }>(defs: readonly Def[] | undefined): Def[] {
  return [...(defs ?? [])].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
}

type Answer = {
  type: string
  requestId?: string
  message?: string
  code?: string
  frame?: unknown
  changes?: { committed?: FramesEvent | null }
}

async function json<T>(response: Promise<Response>): Promise<T> {
  const res = await response
  if (!res.ok) throw new Error(`${res.status} ${await res.text()}`)
  return (await res.json()) as T
}
