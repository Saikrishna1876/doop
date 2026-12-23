import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client, sharedServer, type Server } from './harness.ts'
import { SIGN_IN_PATH } from '../shared/signInPath.ts'

/* A signed-out MCP authorize request must land on a path the SPA owns:
   on the hosted instance `/` is the marketing landing page, which has no
   sign-in form, so a client sent there left people guessing. */

let server: Server

beforeAll(async () => {
  server = await sharedServer()
}, 70_000)

afterAll(() => server?.stop())

describe('MCP sign-in redirect', () => {
  it('sends a signed-out authorize request to the sign-in page with the request intact', async () => {
    const browser = new Client(server)
    const registered = await browser.post('/api/auth/mcp/register', {
      client_name: 'Claude Code',
      redirect_uris: ['http://127.0.0.1:9/cb'],
      token_endpoint_auth_method: 'none',
    })
    const { client_id: clientId } = (await registered.json()) as { client_id: string }
    const query = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: 'http://127.0.0.1:9/cb',
      code_challenge: 'x'.repeat(43),
      code_challenge_method: 'S256',
      state: 's1',
    })
    const res = await browser.navigate(`/api/auth/mcp/authorize?${query}`)
    expect(res.status).toBe(302)
    const location = new URL(res.location ?? '', server.base)
    expect(location.origin).toBe(server.base)
    expect(location.pathname).toBe(SIGN_IN_PATH)
    expect(location.searchParams.get('client_id')).toBe(clientId)
    expect(location.searchParams.get('response_type')).toBe('code')
    expect(location.searchParams.get('state')).toBe('s1')
  })

  it("never sends a request for a client it does not know to that request's redirect", async () => {
    const query = 'client_id=abc&response_type=code&redirect_uri=https%3A%2F%2Fexample.com%2Fcb&state=s1'
    const res = await new Client(server).navigate(`/api/auth/mcp/authorize?${query}`)
    expect(res.status).toBe(302)
    const location = new URL(res.location ?? '', server.base)
    expect(location.origin).toBe(server.base)
    expect(location.searchParams.get('error')).toBe('invalid_client')
  })
})
