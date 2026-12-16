import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { WebSocket } from 'ws'
import { Client, startServer, type Server } from './harness'
import { until } from './support/until'
import type { ElementComment } from '../shared/types.ts'

/*
 * Comments are not read at boot: a canvas's comments come into memory when it opens, or when a
 * route names one of them by id, and go again once the canvas is idle.
 */

const PASSWORD = 'password12345'

describe('comments, read when their canvas is in use', () => {
  let server: Server
  let owner: Client
  let canvasId: string
  let note: ElementComment
  let request: ElementComment

  const inMemory = async () =>
    ((await (await fetch(`${server.base}/healthz/store`)).json()) as { comments: number }).comments

  beforeAll(async () => {
    const first = await startServer()
    owner = await new Client(first).signUp('owner@comments.test', 'Owner')
    const canvas = (await (await owner.post('/api/canvases', { name: 'Pins' })).json()) as {
      id: string
      pages: { id: string }[]
    }
    canvasId = canvas.id
    const pageId = canvas.pages[0]!.id
    const post = async (text: string) =>
      (await (
        await owner.post(`/api/canvases/${canvasId}/comments`, { pageId, x: 1, y: 2, text })
      ).json()) as ElementComment
    note = await post('A note')
    request = await post('An old request')
    /* an agent was answering it when the process stopped */
    await first.settleWrites()
    await first.sql(`update comments set for_agent = true, claimed_by = 'Doop' where id = '${request.id}'`)
    await first.stop({ keepData: true })
    /* a short idle time, so the canvas's comments go soon after it is left */
    server = await startServer({ CANVAS_IDLE_MS: '1000' }, first.dataDir)
    owner = new Client(server)
    const signIn = { email: 'owner@comments.test', password: PASSWORD }
    expect((await owner.post('/api/auth/sign-in/email', signIn)).status).toBe(200)
  }, 120_000)

  afterAll(() => server?.stop())

  it('reads none at boot, and fails a request an agent had claimed', async () => {
    expect(await inMemory()).toBe(0)
    const [row] = await server.sql(`select failed_at, failure_reason from comments where id = '${request.id}'`)
    expect(row?.failed_at).not.toBeNull()
    expect(row?.failure_reason).toContain('stopped before finishing')
  })

  it('resolves a comment named by id alone, its canvas closed', async () => {
    const res = await owner.post(`/api/comments/${note.id}/resolve`, {})
    expect(res.status).toBe(200)
    expect(((await res.json()) as ElementComment).resolvedAt).toBeTypeOf('number')
    expect(await inMemory()).toBe(1)
    expect((await owner.post('/api/comments/nope/resolve', {})).status).toBe(404)
  })

  it('sends the comments with the room’s first state, and drops them once the canvas is idle', async () => {
    const messages: { type: string; comments?: ElementComment[] }[] = []
    const ws = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { Cookie: owner.header() } })
    ws.on('open', () => ws.send(JSON.stringify({ type: 'join', canvasId, clientId: 'pins', name: 'o', kind: 'user' })))
    ws.on('message', (data) => messages.push(JSON.parse(String(data)) as (typeof messages)[number]))
    ws.on('error', () => {})
    const init = await until(() => messages.find((message) => message.type === 'init'))
    expect(init.comments?.map((c) => c.id).sort()).toEqual([note.id, request.id].sort())
    expect(init.comments?.find((c) => c.id === note.id)?.resolvedAt).toBeTypeOf('number')
    expect(init.comments?.find((c) => c.id === request.id)?.failedAt).toBeTypeOf('number')
    ws.close()
    await until(async () => (await inMemory()) === 0, { what: 'the idle canvas’s comments dropped' })
  })
})
