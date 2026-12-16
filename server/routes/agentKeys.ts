import express from 'express'
import { reportError } from '../errorReports.ts'
import * as agentKeys from '../agentKeys.ts'
import * as mcpConnections from '../mcpConnections.ts'
import { imageModelAvailability } from '../imageGen.ts'
import { setImagePref } from '../imagePrefs.ts'
import { customProvidersEnabled } from '../customProviderFetch.ts'

export function mountAgentKeysRoutes(app: express.Express) {
  /* ---- which image model generate_image draws with (the shared registry;
   entries the payer cannot run are shown but disabled) */

  app.get('/api/image-model', (req, res) => {
    imageModelAvailability(req.user!.id)
      /* whether the card may offer to add an image provider of one's own */
      .then((models) => res.json({ models, customProviders: customProvidersEnabled() }))
      .catch((error: unknown) => {
        reportError(error, { where: 'image_model.read', req })
        res.status(500).json({ error: 'image models unavailable' })
      })
  })

  app.put('/api/image-model', async (req, res) => {
    try {
      const model = String(req.body?.model ?? '')
      const models = await imageModelAvailability(req.user!.id)
      const entry = models.find((m) => m.id === model)
      if (!entry) throw new Error('unknown image model')
      if (!entry.available) throw new Error('that image model is not available on your account or this server')
      await setImagePref(req.user!.id, model)
      res.json({ models: await imageModelAvailability(req.user!.id), customProviders: customProvidersEnabled() })
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : 'could not change the image model' })
    }
  })

  /* ---- Agent keys: account-scoped bearer credentials for /mcp, the headless
   agent path (see server/agentKeys.ts). The secret appears exactly once, in
   the create response; the list carries only each key's start. The /api
   session gate above means impersonating admins can look but not mint. */

  app.get('/api/agent-keys', async (req, res) => {
    res.json(await agentKeys.listAgentKeys(req.user!.id))
  })

  app.post('/api/agent-keys', async (req, res) => {
    const key = await agentKeys.createAgentKey(req.user!.id, String(req.body?.name ?? ''))
    if (!key) return res.status(400).json({ error: 'agent key limit reached — revoke one you no longer use' })
    res.json(key)
  })

  app.delete('/api/agent-keys/:id', async (req, res) => {
    if (!(await agentKeys.deleteAgentKey(req.user!.id, req.params.id)))
      return res.status(404).json({ error: 'agent key not found' })
    res.json({ ok: true })
  })

  /* ---- Connected agents: the MCP clients this person authorized over OAuth
   (server/mcpConnections.ts). Disconnect deletes the client's tokens and
   consent for this account only; the next /mcp call it makes is refused. */

  app.get('/api/mcp-connections', async (req, res) => {
    res.json(await mcpConnections.listMcpConnections(req.user!.id))
  })

  app.delete('/api/mcp-connections/:clientId', async (req, res) => {
    if (!(await mcpConnections.disconnectMcpClient(req.user!.id, req.params.clientId)))
      return res.status(404).json({ error: 'connected agent not found' })
    res.json({ ok: true })
  })
}
