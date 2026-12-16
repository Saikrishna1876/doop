import { loadCanvas, loadFrame } from '../middleware/canvasLoading.ts'
import express from 'express'
import { handleMcpRequest } from '../mcp.ts'
import { fitExportScale, fullFrameRenderScale, parseExportScale } from '../../shared/exportScale.ts'
import { requireFrame, requireCanvas } from '../middleware/canvasAccess.ts'
import { sendRenderFailure } from '../middleware/renderFailure.ts'

export function mountExportsRoutes(app: express.Express) {
  app.get('/api/frames/:id/screenshot.png', loadFrame, async (req, res) => {
    const frame = await requireFrame(req, res, req.params.id, 'view')
    if (!frame) return
    try {
      const { renderFrame } = await import('../screenshot.ts')
      const scale = fitExportScale(frame, parseExportScale(req.query.scale) ?? 1)
      const png = await renderFrame(frame, fullFrameRenderScale(frame, scale))
      res.type('png').send(png)
    } catch (e) {
      sendRenderFailure(res, e)
    }
  })

  /* Vector PDF of frames on a canvas, a page per frame: ?frames=<id>,<id>
   picks frames, pages in the order listed, else ?page=<pageId> (default the
   first page) takes every visible frame there, in reading order. A GET so a read-only
   impersonation session can export too. */
  app.get('/api/canvases/:id/export.pdf', loadCanvas, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'view')
    if (!canvas) return
    const pdf = await import('../pdfExport.ts')
    const frameIds = typeof req.query.frames === 'string' ? req.query.frames.split(',').filter(Boolean) : undefined
    const pageId = typeof req.query.page === 'string' && req.query.page ? req.query.page : undefined
    const selection = pdf.selectPdfFrames(canvas, { frameIds, pageId })
    if (!selection.ok) return res.status(selection.status).json({ error: selection.error })
    if (!pdf.pdfRendererAvailable()) {
      return res.status(503).json({ error: pdf.PDF_UNAVAILABLE_MESSAGE })
    }
    if (!pdf.takePdfExportSlot(req.user!.id)) {
      res.set('Retry-After', '60')
      return res.status(429).json({ error: 'PDF export rate limit — wait a minute' })
    }
    try {
      const buf = await pdf.renderFramesPdf(selection.frames)
      res.set('Content-Type', 'application/pdf')
      res.set('Content-Disposition', `attachment; filename="${pdf.pdfFileName(canvas, selection.frames)}"`)
      res.set('Cache-Control', 'no-store')
      return res.send(buf)
    } catch (e) {
      if (e instanceof pdf.PdfRendererUnavailableError) return res.status(503).json({ error: e.message })
      return sendRenderFailure(res, e, 'PDF export failed')
    }
  })

  /* MCP endpoint — point any MCP-capable AI at http://localhost:PORT/mcp.
   Protected by OAuth: unauthenticated calls get 401 + discovery pointers. */
  app.all('/mcp', handleMcpRequest)
}
