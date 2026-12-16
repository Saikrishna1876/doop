import { env } from '../env.ts'
import express from 'express'
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from '@better-auth/oauth-provider'
import { auth } from '../auth.ts'
import { MCP_SCOPES } from '../mcpOAuth.ts'

export function mountMcpRoutes(app: express.Express) {
  /* OAuth discovery metadata at the root, where MCP clients look for it
   (better-auth serves these under /api/auth; we bridge the web-standard
   handlers into Express). The provider names its end-session endpoint, which Doop keeps
   closed (UNUSED_AUTH_PATHS): a document must not send a client to an address that answers
   404, so it is left out. */
  function discoveryDocument(handler: (req: globalThis.Request) => Promise<globalThis.Response>) {
    return async (req: express.Request, res: express.Response) => {
      const out = await handler(new globalThis.Request(`${req.protocol}://${req.get('host')}${req.originalUrl}`))
      const { end_session_endpoint: _closed, ...document } = (await out.json()) as Record<string, unknown>
      res.status(out.status)
      out.headers.forEach((v, k) => k.toLowerCase() !== 'content-length' && res.setHeader(k, v))
      res.send(JSON.stringify(document))
    }
  }

  app.get('/.well-known/oauth-authorization-server', (req, res) =>
    discoveryDocument(oauthProviderAuthServerMetadata(auth))(req, res),
  )

  /* The same document under the OpenID Connect name: ChatGPT accepts either,
   but its Enterprise workspace-domain restriction reads only this one (it
   needs the userinfo_endpoint better-auth already lists there). */
  app.get('/.well-known/openid-configuration', (req, res) =>
    discoveryDocument(oauthProviderOpenIdConfigMetadata(auth))(req, res),
  )

  /* Protected-resource metadata must name the exact endpoint the CLIENT
   connected to (RFC 9728 §3.3 — strict clients such as Muse reject a `resource`
   that differs from the URL they called, so it is `<origin>/mcp`, never the bare
   origin), while the authorization server stays on the canonical origin. In dev
   the app may be reached via :4300, :4301 (vite port bump) or :4400 — all must
   validate, so the origin is echoed from the request. Both well-known paths
   serve the same document, the shape Linear ships. */
  function protectedResourceMetadata(req: express.Request, res: express.Response) {
    res.json({
      resource: `${req.protocol}://${req.get('host')}/mcp`,
      authorization_servers: [env.BETTER_AUTH_URL],
      jwks_uri: `${env.BETTER_AUTH_URL}/api/auth/jwks`,
      scopes_supported: MCP_SCOPES,
      bearer_methods_supported: ['header'],
      resource_signing_alg_values_supported: ['RS256'],
    })
  }

  app.get('/.well-known/oauth-protected-resource', protectedResourceMetadata)

  /* path-aware variant some clients probe for a resource at /mcp */
  app.get('/.well-known/oauth-protected-resource/mcp', protectedResourceMetadata)
}
