import path from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, startServer, type Server } from './harness.ts'
import journal from '../server/db/migrations/meta/_journal.json' with { type: 'json' }

/* Migration 0074 carries what better-auth 1.6's MCP plugin stored over to the tables of
   @better-auth/oauth-provider. An agent connected before the upgrade holds an access token, a
   refresh token and, for some clients, a secret; none of them may stop working, and nobody
   should be asked to approve again a client they already approved.

   The database here is one a 1.6 server left: the new tables and the migration's journal row
   are taken away again, the old tables filled, and the server booted on it, so the migration
   runs the way it will on an instance that upgrades. */

const OAUTH_PROVIDER_MIGRATION = journal.entries.find((entry) => entry.tag === '0074_oauth_provider')!

const NEW_TABLES = [
  'oauth_opaque_access_token',
  'oauth_refresh_token',
  'oauth_client_consent',
  'oauth_client_resource',
  'oauth_client_assertion',
  'oauth_resource',
  'oauth_client',
  'jwks',
]

/* What the migrations after 0074 made. Taking 0074 back takes them back too (the server
   applies every migration newer than the journal's last row), so each must be undone here:
   a migration added after 0074 that creates a table or an index on an older table lists it. */
const LATER_TABLES = ['component_refs', 'actor_ticket_holders', 'cli_agent_preferences', 'property_edits']
const LATER_INDEXES = ['canvases_owner_idx', 'canvases_workspace_idx', 'canvases_link_access_idx']

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR
const CALLBACK = 'http://127.0.0.1:9/cb'
const WEB_CALLBACK = 'https://agent.example/cb'

let server: Server
let alice: Client

function at(offsetMs: number): string {
  return new Date(Date.now() + offsetMs).toISOString()
}

beforeAll(async () => {
  const first = await startServer()
  alice = await new Client(first).signUp('migrated-alice@test.dev', 'Alice')
  const aliceId = ((await (await alice.get('/api/me')).json()) as { id: string }).id
  await first.settleWrites()
  await first.stop({ keepData: true })

  const pg = new PGlite(path.join(first.dataDir, 'data', 'pg'))
  try {
    for (const table of [...NEW_TABLES, ...LATER_TABLES]) await pg.exec(`DROP TABLE "${table}" CASCADE`)
    await pg.exec(
      'ALTER TABLE "frames" DROP COLUMN "height_mode", DROP COLUMN "asset_refs_pending", DROP COLUMN "outline_at", DROP COLUMN "html_length", DROP COLUMN "colors", DROP COLUMN "fonts", DROP COLUMN "sync_marker"',
    )
    await pg.exec('ALTER TABLE "workspaces" DROP COLUMN "frame_statuses"')
    await pg.exec('ALTER TABLE "components" DROP COLUMN "community_origin"')
    await pg.exec('ALTER TABLE "comments" DROP COLUMN "author_kind", DROP COLUMN "edited_at"')
    await pg.exec('ALTER TABLE "canvases" DROP COLUMN "decision_capture_enabled", DROP COLUMN "pending_actor_revoke"')
    for (const index of LATER_INDEXES) await pg.exec(`DROP INDEX "${index}"`)
    await pg.query('DELETE FROM drizzle.__drizzle_migrations WHERE created_at >= $1', [OAUTH_PROVIDER_MIGRATION.when])
    const application = `INSERT INTO oauth_application (id, name, client_id, client_secret, redirect_urls, type, user_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`
    await pg.query(application, [
      'app-1',
      'Claude Code',
      'public-client',
      '',
      `${CALLBACK},cursor://agent/cb`,
      'public',
      null,
    ])
    await pg.query(application, ['app-2', 'Web Agent', 'web-client', 'old-secret', WEB_CALLBACK, 'web', aliceId])
    /* registered by an account that has since been deleted: the client stays, unowned */
    await pg.query(application, ['app-3', 'Orphan', 'orphan-client', '', CALLBACK, 'public', 'gone-user'])

    const token = `INSERT INTO oauth_access_token (id, access_token, refresh_token, access_token_expires_at, refresh_token_expires_at, client_id, user_id, scopes, created_at, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`
    const row = (id: string, accessTtl: number, refreshTtl: number, clientId: string, userId: string, scopes: string) =>
      pg.query(token, [
        id,
        `at-${id}`,
        `rt-${id}`,
        at(accessTtl),
        at(refreshTtl),
        clientId,
        userId,
        scopes,
        at(-2 * DAY),
        at(-HOUR),
      ])
    await row('live', HOUR / 2, 20 * DAY, 'public-client', aliceId, 'openid profile email offline_access')
    await row('stale', -DAY, 20 * DAY, 'public-client', aliceId, 'openid offline_access')
    await row('online', HOUR / 2, 20 * DAY, 'public-client', aliceId, 'openid')
    await row('web', HOUR / 2, 20 * DAY, 'web-client', aliceId, 'openid offline_access')
    await row('ghost', HOUR / 2, 20 * DAY, 'public-client', 'gone-user', 'openid offline_access')
    await row('unknown', HOUR / 2, 20 * DAY, 'no-such-client', aliceId, 'openid offline_access')

    const consent = `INSERT INTO oauth_consent (id, client_id, user_id, scopes, consent_given) VALUES ($1, $2, $3, $4, $5)`
    await pg.query(consent, ['consent-1', 'public-client', aliceId, 'openid', true])
    await pg.query(consent, ['consent-2', 'public-client', aliceId, 'openid profile email offline_access', true])
    await pg.query(consent, ['consent-3', 'web-client', aliceId, 'openid', false])
  } finally {
    await pg.close()
  }
  server = await startServer({}, first.dataDir)
}, 140_000)

afterAll(() => server?.stop())

function mcpPing(accessToken: string) {
  return fetch(`${server.base}/mcp`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  })
}

function tokenRequest(form: Record<string, string>, headers: Record<string, string> = {}) {
  return fetch(`${server.base}/api/auth/mcp/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(form),
  })
}

interface Tokens {
  access_token: string
  refresh_token?: string
}

describe('agents connected before the upgrade', () => {
  it('keeps the browser session', async () => {
    expect(((await (await alice.get('/api/me')).json()) as { email: string }).email).toBe('migrated-alice@test.dev')
  })

  it('still accepts an access token issued before it, until that token expires', async () => {
    expect((await mcpPing('at-live')).status).toBe(200)
    expect((await mcpPing('at-online')).status).toBe(200)
    expect((await mcpPing('at-stale')).status).toBe(401)
    /* tokens of an account or a client that no longer exists were never usable */
    expect((await mcpPing('at-ghost')).status).toBe(401)
    expect((await mcpPing('at-unknown')).status).toBe(401)
  })

  it('refreshes on a refresh token issued before it, at the token endpoint the client stored', async () => {
    const res = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: 'rt-stale',
      client_id: 'public-client',
    })
    expect(res.status).toBe(200)
    const tokens = (await res.json()) as Tokens
    expect((await mcpPing(tokens.access_token)).status).toBe(200)

    /* and goes on refreshing with what it was given */
    const next = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token!,
      client_id: 'public-client',
    })
    expect(next.status).toBe(200)
    expect((await mcpPing(((await next.json()) as Tokens).access_token)).status).toBe(200)
  })

  it('refreshes a client that sends JSON and names the MCP resource, as 1.6 let it', async () => {
    const res = await fetch(`${server.base}/api/auth/mcp/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        grant_type: 'refresh_token',
        refresh_token: 'rt-live',
        client_id: 'public-client',
        resource: `${server.base}/mcp`,
      }),
    })
    expect(res.status).toBe(200)
    const tokens = (await res.json()) as Tokens
    /* an opaque token the server looks up, not a JWT for the resource */
    expect(tokens.access_token.split('.')).toHaveLength(1)
    expect((await mcpPing(tokens.access_token)).status).toBe(200)
  })

  it('does not refresh a grant that never had offline_access, as before', async () => {
    const res = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: 'rt-online',
      client_id: 'public-client',
    })
    expect(res.status).toBe(400)
    expect(((await res.json()) as { error: string }).error).toBe('invalid_grant')
  })

  it('knows a confidential client by the secret it was given, in the header or in the body', async () => {
    const basic = await tokenRequest(
      { grant_type: 'refresh_token', refresh_token: 'rt-web' },
      { Authorization: `Basic ${Buffer.from('web-client:old-secret').toString('base64')}` },
    )
    expect(basic.status).toBe(200)
    const tokens = (await basic.json()) as Tokens

    const inBody = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: tokens.refresh_token!,
      client_id: 'web-client',
      client_secret: 'old-secret',
    })
    expect(inBody.status).toBe(200)

    const wrong = await tokenRequest({
      grant_type: 'refresh_token',
      refresh_token: ((await inBody.json()) as Tokens).refresh_token!,
      client_id: 'web-client',
      client_secret: 'not-the-secret',
    })
    expect(wrong.ok).toBe(false)
    expect(((await wrong.json()) as { error: string }).error).toBe('invalid_client')
  })

  it('asks for no new approval of a client and scopes already approved', async () => {
    const query = new URLSearchParams({
      client_id: 'public-client',
      response_type: 'code',
      redirect_uri: CALLBACK,
      code_challenge: 'x'.repeat(43),
      code_challenge_method: 'S256',
      scope: 'openid profile email offline_access',
      state: 'st',
    })
    const res = await alice.navigate(`/api/auth/mcp/authorize?${query}`)
    expect(res.status).toBe(302)
    const location = new URL(res.location ?? '', server.base)
    expect(location.origin + location.pathname).toBe(CALLBACK)
    expect(location.searchParams.has('code')).toBe(true)

    /* the private-scheme redirect it registered is still its own */
    query.set('redirect_uri', 'cursor://agent/cb')
    const other = await alice.navigate(`/api/auth/mcp/authorize?${query}`)
    expect(other.location).toMatch(/^cursor:\/\/agent\/cb\?code=/)

    /* an approval that was never given is not one now */
    const web = new URLSearchParams({
      client_id: 'web-client',
      response_type: 'code',
      redirect_uri: WEB_CALLBACK,
      scope: 'openid',
    })
    const asked = await alice.navigate(`/api/auth/mcp/authorize?${web}`)
    expect(new URL(asked.location ?? '', server.base).pathname).toBe('/oauth/consent')
  })

  it('lists them in Settings and disconnects them', async () => {
    const before = (await (await alice.get('/api/mcp-connections')).json()) as { clientId: string; name: string }[]
    expect(before.map((c) => c.name).sort()).toEqual(['Claude Code', 'Web Agent'])

    expect((await alice.delete('/api/mcp-connections/public-client')).status).toBe(200)
    expect((await mcpPing('at-online')).status).toBe(401)
    const after = (await (await alice.get('/api/mcp-connections')).json()) as { clientId: string }[]
    expect(after.map((c) => c.clientId)).toEqual(['web-client'])
  })
})
