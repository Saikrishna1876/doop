import { loadCanvas } from '../middleware/canvasLoading.ts'
import { env } from '../env.ts'
import { PRO_UPLOAD_BYTES } from '../../shared/billing.ts'
import express from 'express'
import { uploadCap } from '../entitlements.ts'
import { createAsset, storeAsset } from '../assets.ts'
import { requireCanvas } from '../middleware/canvasAccess.ts'

export function mountUploadsRoutes(app: express.Express) {
  /* Pasted images use the same type detection and plan limits as MCP uploads.
   A capture stylesheet is stored with a fixed CSS media type and a 5 MB cap. */
  app.post(
    '/api/canvases/:id/assets',
    loadCanvas,
    express.raw({ type: () => true, limit: PRO_UPLOAD_BYTES + 1024 }),
    async (req, res) => {
      const c = await requireCanvas(req, res, req.params.id, 'edit')
      if (!c) return
      try {
        const bytes = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0)
        const meta = { canvasId: c.id, ownerId: req.user!.id, uploadedBy: req.user!.name }
        const limit = uploadCap({ canvasId: c.id, userId: req.user!.id })
        const stylesheet = req.is('text/css')
        if (stylesheet && (!bytes.length || bytes.length > Math.min(5_000_000, limit.bytes)))
          return res.status(400).json({ error: 'Capture stylesheet must be between 1 byte and 5 MB' })
        const asset = stylesheet
          ? await storeAsset(bytes, { mime: 'text/css', ext: 'css' }, meta)
          : await createAsset(bytes, meta, limit)
        /* absolute like the MCP flow: frame HTML renders inside sandboxed
         srcdoc iframes where root-relative URLs don't resolve */
        res.json({ url: `${env.BETTER_AUTH_URL}/a/${asset.id}.${asset.ext}`, mime: asset.mime, size: asset.size })
      } catch (e) {
        res.status(400).json({ error: e instanceof Error ? e.message : 'upload failed' })
      }
    },
  )
}
