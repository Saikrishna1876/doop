import { loadCanvas, loadCanvasContent } from '../middleware/canvasLoading.ts'
import { canvasPages, framePageId, samePages } from '../../shared/pages.ts'
import { normalizePageBackground } from '../../shared/pageBackground.ts'
import express from 'express'
import { GuideLimitError, PageLimitError } from '../store.ts'
import { parseGuide } from '../../shared/guides.ts'
import * as actions from '../actions.ts'
import { captureFeature } from '../featureEvents.ts'
import { reportError } from '../errorReports.ts'
import { requireCanvas, userActor } from '../middleware/canvasAccess.ts'

export function mountPagesRoutes(app: express.Express) {
  app.put('/api/canvases/:id/pages', loadCanvas, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const pages = req.body?.pages
    if (
      !Array.isArray(pages) ||
      !pages.length ||
      pages.length > 100 ||
      pages.some(
        (p) =>
          !p ||
          typeof p.id !== 'string' ||
          !p.id.trim() ||
          p.id.length > 100 ||
          typeof p.name !== 'string' ||
          !p.name.trim() ||
          p.name.length > 100,
      ) ||
      new Set(pages.map((p) => p.id)).size !== pages.length
    ) {
      return res.status(400).json({ error: 'Provide 1–100 pages with unique IDs and names of up to 100 characters.' })
    }
    if (!samePages(req.body?.expectedPages, canvasPages(canvas)))
      return res
        .status(409)
        .json({ error: 'Pages changed since you opened them. Please try again.', pages: canvasPages(canvas) })
    const firstId = canvas.pages?.[0]?.id ?? `${canvas.id}:page1`
    if (canvas.frames.some((f) => !pages.some((p) => p.id === (f.pageId ?? firstId)))) {
      return res.status(400).json({ error: 'Move the frames to another page before deleting this page.' })
    }
    const clean = pages.map((p) => ({ id: p.id, name: p.name.trim() }))
    const actor = userActor(req)
    res.json(actions.setCanvasPages(canvas.id, clean, actor))
  })

  /* a page's own canvas color (`#rrggbb`); null puts the theme paper back */
  app.put('/api/canvases/:id/pages/:pageId/background', loadCanvasContent, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const color: unknown = req.body?.color
    const background = color === null ? null : normalizePageBackground(color)
    if (color !== null && !background)
      return res.status(400).json({ error: 'color must be a hex color such as #f5f5f5, or null' })
    if (!canvasPages(canvas).some((p) => p.id === req.params.pageId))
      return res.status(404).json({ error: 'page not found' })
    const actor = userActor(req)
    const pages = actions.setPageBackground(canvas.id, req.params.pageId, background, actor)
    if (pages)
      captureFeature(req.user!.id, 'page_background_changed', 'ui', { canvas_id: canvas.id, cleared: !background })
    res.json(pages)
  })

  /* the frame a page's prototype flow starts on; null clears it */
  app.put('/api/canvases/:id/pages/:pageId/flow-start', loadCanvasContent, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const frameId: unknown = req.body?.frameId
    if (frameId !== null && typeof frameId !== 'string')
      return res.status(400).json({ error: 'frameId must be a string or null' })
    if (!canvasPages(canvas).some((p) => p.id === req.params.pageId))
      return res.status(404).json({ error: 'page not found' })
    if (frameId !== null) {
      const frame = canvas.frames.find((f) => f.id === frameId)
      if (!frame) return res.status(400).json({ error: `no frame ${frameId} on this canvas` })
      if (framePageId(canvas, frame) !== req.params.pageId)
        return res.status(400).json({ error: 'the start frame must be on the same page' })
    }
    const actor = userActor(req)
    const pages = actions.setFlowStart(canvas.id, req.params.pageId, frameId, actor)
    if (pages)
      captureFeature(req.user!.id, 'prototype_start_set', 'ui', { canvas_id: canvas.id, cleared: frameId === null })
    res.json(pages)
  })

  /* Ruler guides, one per request so two people dragging different guides
   never overwrite each other. The id is the client's, which lets undo put
   a removed guide back as itself. */
  app.put('/api/canvases/:id/guides/:guideId', loadCanvasContent, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const guide = parseGuide(
      req.params.guideId,
      req.body,
      canvasPages(canvas).map((page) => page.id),
    )
    if (typeof guide === 'string') return res.status(400).json({ error: guide })
    const actor = userActor(req)
    try {
      res.json(actions.setGuide(canvas.id, guide, actor))
    } catch (e) {
      if (e instanceof GuideLimitError) return res.status(400).json({ error: e.message })
      throw e
    }
  })

  app.delete('/api/canvases/:id/guides/:guideId', loadCanvasContent, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const actor = userActor(req)
    /* idempotent: a guide a collaborator already removed is just as gone */
    actions.deleteGuide(canvas.id, req.params.guideId, actor)
    res.json({ ok: true })
  })

  app.post('/api/canvases/:id/pages/:pageId/duplicate', loadCanvasContent, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    if (!canvasPages(canvas).some((page) => page.id === req.params.pageId))
      return res.status(404).json({ error: 'page not found' })
    const actor = userActor(req)
    try {
      const copy = await actions.duplicatePage(canvas.id, req.params.pageId, actor)
      if (!copy) return res.status(404).json({ error: 'page not found' })
      res.json({ page: copy.page, pages: copy.pages, frames: copy.frames })
    } catch (e) {
      if (e instanceof PageLimitError || e instanceof GuideLimitError) return res.status(400).json({ error: e.message })
      reportError(e, { where: 'pages.duplicate', req })
      res.status(500).json({ error: 'Could not duplicate the page. Please try again.' })
    }
  })
}
