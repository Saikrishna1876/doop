import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { CliError, EXIT } from './errors.ts'
import { credentialsPath } from './project.ts'

/**
 * Signing the CLI in to Paper's remote MCP server (https://mcp.paper.design), for `doop import
 * paper` on a machine without Paper's desktop app. Paper's login server takes clients that
 * register themselves (RFC 7591) and has the device grant (RFC 8628), so the CLI registers once
 * per sign-in, prints a code and a link, and polls until the person approves in any browser:
 * nothing has to reach this machine, which may be one they are only connected to. The tokens
 * are kept in `paper.json` beside the Doop credentials (0600) and refreshed when they run out.
 * They are Paper's and go to Paper alone, never to a Doop server.
 */

const PAPER_REMOTE = 'https://mcp.paper.design'

interface PaperSession {
  server: string
  tokenEndpoint: string
  clientId: string
  accessToken: string
  refreshToken?: string
  /** ms since the epoch */
  expiresAt: number
}

interface TokenAnswer {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  error?: string
  error_description?: string
}

const REQUEST_TIMEOUT_MS = 20_000
const SCOPE = 'openid offline_access'
const DEVICE_GRANT = 'urn:ietf:params:oauth:grant-type:device_code'

function sessionPath(env: NodeJS.ProcessEnv): string {
  return join(dirname(credentialsPath(env)), 'paper.json')
}

function readSession(env: NodeJS.ProcessEnv): PaperSession | undefined {
  const path = sessionPath(env)
  if (!existsSync(path)) return undefined
  try {
    const session = JSON.parse(readFileSync(path, 'utf8')) as Partial<PaperSession>
    return session.server && session.tokenEndpoint && session.clientId && session.accessToken
      ? (session as PaperSession)
      : undefined
  } catch {
    return undefined
  }
}

function writeSession(env: NodeJS.ProcessEnv, session: PaperSession): void {
  const path = sessionPath(env)
  mkdirSync(dirname(path), { recursive: true })
  const draft = `${path}.${process.pid}.tmp`
  writeFileSync(draft, `${JSON.stringify(session, null, 2)}\n`, { mode: 0o600 })
  chmodSync(draft, 0o600)
  renameSync(draft, path)
}

async function json<T>(url: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  let response: Response
  try {
    response = await fetch(url, { ...init, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) })
  } catch (error) {
    throw new CliError(`could not reach ${url}: ${error instanceof Error ? error.message : String(error)}`)
  }
  const text = await response.text()
  try {
    return { status: response.status, body: JSON.parse(text) as T }
  } catch {
    throw new CliError(`${url} answered ${response.status} with something that is not JSON`)
  }
}

function form(url: string, fields: Record<string, string>): Promise<{ status: number; body: TokenAnswer }> {
  return json<TokenAnswer>(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams(fields).toString(),
  })
}

interface LoginServer {
  token_endpoint?: string
  registration_endpoint?: string
  device_authorization_endpoint?: string
}

/** Where `server` says to sign in: its protected-resource document names the login server,
 *  whose own document names the endpoints (RFC 9728, RFC 8414). */
async function loginServer(server: string): Promise<Required<LoginServer>> {
  const resource = await json<{ authorization_servers?: string[] }>(
    new URL('/.well-known/oauth-protected-resource', server).href,
  )
  const issuer = resource.body.authorization_servers?.[0]
  if (!issuer) throw new CliError(`${server} does not say where to sign in`)
  const { body } = await json<LoginServer>(new URL('/.well-known/oauth-authorization-server', issuer).href)
  if (!body.token_endpoint || !body.registration_endpoint || !body.device_authorization_endpoint)
    throw new CliError(`${issuer} has no sign-in a command line can use (it needs registration and the device grant)`)
  return body as Required<LoginServer>
}

function kept(session: Omit<PaperSession, 'accessToken' | 'expiresAt'>, answer: TokenAnswer): PaperSession {
  return {
    ...session,
    accessToken: answer.access_token ?? '',
    refreshToken: answer.refresh_token ?? session.refreshToken,
    expiresAt: Date.now() + (answer.expires_in ?? 3600) * 1000,
  }
}

/** Trades the refresh token for an access token made out to the session's server, and keeps both. */
async function renew(env: NodeJS.ProcessEnv, session: PaperSession): Promise<PaperSession> {
  const answer = await form(session.tokenEndpoint, {
    grant_type: 'refresh_token',
    refresh_token: session.refreshToken ?? '',
    client_id: session.clientId,
    resource: session.server,
  })
  if (!answer.body.access_token)
    throw new CliError('the Paper sign-in has run out', EXIT.auth, 'run `doop import paper login` to sign in again')
  const renewed = kept(session, answer.body)
  writeSession(env, renewed)
  return renewed
}

/** `doop import paper login`: registers, prints the code, and waits for the approval. */
export async function paperLogin(env: NodeJS.ProcessEnv, say: (line: string) => void): Promise<string> {
  if (env.CI) throw new CliError('signing in to Paper takes a person at a browser', EXIT.auth, 'in CI, set PAPER_TOKEN')
  const server = /^https?:\/\//.test(env.PAPER_MCP ?? '') ? (env.PAPER_MCP ?? PAPER_REMOTE) : PAPER_REMOTE
  const endpoints = await loginServer(server)
  const registered = await json<{ client_id?: string }>(endpoints.registration_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Doop CLI',
      redirect_uris: ['http://127.0.0.1/callback'],
      grant_types: ['refresh_token', DEVICE_GRANT],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    }),
  })
  const clientId = registered.body.client_id
  if (!clientId) throw new CliError('Paper did not register the CLI as a client', EXIT.auth)

  const started = await json<{
    device_code?: string
    user_code?: string
    verification_uri?: string
    verification_uri_complete?: string
    expires_in?: number
    interval?: number
  }>(endpoints.device_authorization_endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({ client_id: clientId, scope: SCOPE, resource: server }).toString(),
  })
  const grant = started.body
  if (!grant.device_code || !grant.user_code) throw new CliError('Paper did not start the sign-in', EXIT.auth)
  say(`To sign in to Paper, open ${grant.verification_uri_complete ?? grant.verification_uri}`)
  say(`and confirm the code ${grant.user_code}`)

  const deadline = Date.now() + (grant.expires_in ?? 300) * 1000
  let interval = grant.interval ?? 5
  while (Date.now() < deadline) {
    await sleep(interval * 1000)
    const answer = await form(endpoints.token_endpoint, {
      grant_type: DEVICE_GRANT,
      device_code: grant.device_code,
      client_id: clientId,
      resource: server,
    }).catch(() => null)
    if (!answer || answer.status >= 500) continue
    if (answer.body.access_token) {
      /* Paper's device grant ignores `resource` and answers a token for its own login client,
         which the MCP server refuses ("unexpected aud"); a refresh naming the server answers one
         for it. Seen 2026-12-07. */
      await renew(env, kept({ server, tokenEndpoint: endpoints.token_endpoint, clientId }, answer.body))
      return server
    }
    if (answer.body.error === 'authorization_pending') continue
    if (answer.body.error === 'slow_down') {
      interval += 5
      continue
    }
    if (answer.body.error === 'access_denied') throw new CliError('the Paper sign-in was cancelled', EXIT.auth)
    if (answer.body.error === 'expired_token') break
    throw new CliError(
      `Paper refused the sign-in: ${answer.body.error_description ?? answer.body.error ?? answer.status}`,
      EXIT.auth,
    )
  }
  throw new CliError('nobody approved the Paper sign-in in time', EXIT.timeout, 'run `doop import paper login` again')
}

/** `doop import paper logout`: forgets the tokens. True when there were some. */
export function paperLogout(env: NodeJS.ProcessEnv): boolean {
  const path = sessionPath(env)
  if (!existsSync(path)) return false
  rmSync(path)
  return true
}

/** The Paper server this machine is signed in to, if any. */
export function paperSignedInTo(env: NodeJS.ProcessEnv): string | undefined {
  return readSession(env)?.server
}

/** The access token for `server`, refreshed first when it has run out (or `force`: the server
 *  just refused it). Undefined when this machine is not signed in to that server. */
export async function paperToken(env: NodeJS.ProcessEnv, server: string, force = false): Promise<string | undefined> {
  const session = readSession(env)
  if (!session || session.server !== server) return undefined
  if (!force && Date.now() < session.expiresAt - 60_000) return session.accessToken
  if (!session.refreshToken) return force ? undefined : session.accessToken
  return (await renew(env, session)).accessToken
}
