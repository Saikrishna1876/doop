import { loadCanvas } from '../middleware/canvasLoading.ts'
import express from 'express'
import * as ingest from '../ingest.ts'
import { requireDurableCanvas, requireCanvas } from '../middleware/canvasAccess.ts'

export function mountSyncRoutes(app: express.Express) {
  app.get('/api/canvases/:id/sync-keys', loadCanvas, async (req, res) => {
    const c = await requireDurableCanvas(req, res, req.params.id)
    if (!c) return
    const keys = await ingest.listSyncKeys(c.id)
    res.json(keys.map((k) => ({ ...k, frames: ingest.syncedFrameCount(c, k.id) })))
  })

  app.post('/api/canvases/:id/sync-keys', loadCanvas, async (req, res) => {
    const c = await requireDurableCanvas(req, res, req.params.id)
    if (!c) return
    const key = await ingest.createSyncKey(c.id, String(req.body?.name ?? ''), req.user!.id)
    res.json({ ...key, frames: 0 })
  })

  /* the flow map is design insight, not a credential — anyone who can see the
   frames can see how they connect */
  app.get('/api/canvases/:id/sync-flow', loadCanvas, async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'view')
    if (!c) return
    res.json(await ingest.getSyncFlow(c))
  })

  app.delete('/api/canvases/:id/sync-keys/:keyId', loadCanvas, async (req, res) => {
    if (!(await requireDurableCanvas(req, res, req.params.id))) return
    if (!(await ingest.deleteSyncKey(req.params.id, req.params.keyId)))
      return res.status(404).json({ error: 'sync key not found' })
    res.json({ ok: true })
  })
}
