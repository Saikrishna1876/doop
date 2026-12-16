import express from 'express'
import { fromNodeHeaders } from 'better-auth/node'
import { auth } from '../auth.ts'
import { consentClient } from '../mcpOAuth.ts'

export function mountMcpConsentRoutes(app: express.Express) {
  /* The consent page (/oauth/consent) is opened by the provider with the authorize request in
   its query string, signed. The page sends that string back as `oauth_query`: the client's name
   is read from it once the signature checks (server/mcpOAuth.ts), never from a name or id the
   page supplies, and the answer is recorded for the account whose session asks. */
  const CONSENT_EXPIRED = 'This connection request has expired. Start again from your agent.'

  app.get('/api/mcp-consent', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store')
      const query = typeof req.query.oauth_query === 'string' ? req.query.oauth_query : ''
      const client = await consentClient(query, (await auth.$context).secret)
      if (!client) return res.status(404).json({ error: CONSENT_EXPIRED })
      res.json(client)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/mcp-consent', async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store')
      if (typeof req.body?.accept !== 'boolean') return res.status(400).json({ error: 'Choose whether to connect.' })
      const query = typeof req.body.oauth_query === 'string' ? req.body.oauth_query.replace(/^\?/, '') : ''
      if (!(await consentClient(query, (await auth.$context).secret)))
        return res.status(404).json({ error: CONSENT_EXPIRED })
      const result = await auth.api.oauth2Consent({
        headers: fromNodeHeaders(req.headers),
        body: { accept: req.body.accept, oauth_query: query },
      })
      res.json({ redirectURI: result.url })
    } catch (error) {
      next(error)
    }
  })
}
