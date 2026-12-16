import { loadCanvas } from '../middleware/canvasLoading.ts'
import express from 'express'
import * as actions from '../actions.ts'
import * as persist from '../db/persist.ts'
import * as allowance from '../allowance.ts'
import { exceedsCardTargetLimit, MAX_CARD_TARGETS } from '../../shared/cardScope.ts'
import { requireCanvas } from '../middleware/canvasAccess.ts'

export function mountCardsRoutes(app: express.Express) {
  app.post('/api/canvases/:id/cards', loadCanvas, async (req, res) => {
    if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
    const title = String(req.body?.title ?? '').trim()
    if (!title) return res.status(400).json({ error: 'empty title' })
    if (exceedsCardTargetLimit(req.body?.scope)) {
      return res.status(400).json({ error: `Select up to ${MAX_CARD_TARGETS} targets per prompt` })
    }
    const gate = await allowance.consumeResidentTask(req.user!.id)
    if (!gate.ok) {
      return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
    }
    const card = await actions.addQueuedCard(
      req.params.id,
      title,
      req.user!.name,
      req.body?.agents,
      req.body?.attachments,
      req.user!.id,
      req.body?.scope,
      req.body?.runner,
    )
    if (!card) {
      await allowance.refundResidentTask(gate, req.user!.id)
      return res.status(404).json({ error: 'Canvas or selected targets no longer available' })
    }
    res.json(card)
  })

  app.post('/api/canvases/:canvasId/cards/:id/done', async (req, res) => {
    if (!(await requireCanvas(req, res, req.params.canvasId, 'edit'))) return
    const card = await actions.completeCard(req.params.canvasId, req.params.id)
    if (!card) return res.status(404).json({ error: 'card not found' })
    res.json(card)
  })

  app.post('/api/canvases/:canvasId/cards/:id/retry', async (req, res) => {
    if (!(await requireCanvas(req, res, req.params.canvasId, 'edit'))) return
    const gate = await allowance.consumeResidentTask(req.user!.id)
    if (!gate.ok) {
      return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
    }
    const card = await actions.retryCard(req.params.canvasId, req.params.id, req.user!.name)
    if (!card) return res.status(404).json({ error: 'card not found' })
    res.json(card)
  })

  app.post('/api/canvases/:canvasId/cards/:id/stop', async (req, res) => {
    if (!(await requireCanvas(req, res, req.params.canvasId, 'edit'))) return
    const card = await actions.stopCard(req.params.canvasId, req.params.id, req.user!.name)
    if (!card) return res.status(404).json({ error: 'card not found' })
    res.json(card)
  })

  app.post('/api/tasks/:id/feedback', async (req, res) => {
    const canvasId = await persist.taskCanvasId(req.params.id)
    if (!canvasId) return res.status(404).json({ error: 'task not found' })
    if (!(await requireCanvas(req, res, canvasId, 'edit'))) return
    /* only a task the canvas still shows takes a reply: checked before the reply is charged */
    if (!(await actions.task(canvasId, req.params.id))) return res.status(404).json({ error: 'task not found' })
    const text = String(req.body?.text ?? '').trim()
    if (!text) return res.status(400).json({ error: 'empty text' })
    const gate = await allowance.consumeResidentTask(req.user!.id)
    if (!gate.ok) {
      return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
    }
    const fb = await actions.addTaskFeedback(canvasId, req.params.id, req.user!.name, text, req.user!.id)
    if (!fb) return res.status(404).json({ error: 'task not found or empty text' })
    res.json(fb)
  })

  app.post('/api/feedback/:id/retry', async (req, res) => {
    const canvasId = await persist.feedbackCanvasId(req.params.id)
    if (!canvasId) return res.status(404).json({ error: 'feedback not found' })
    if (!(await requireCanvas(req, res, canvasId, 'edit'))) return
    if (!(await actions.feedback(canvasId)).some((feedback) => feedback.id === req.params.id))
      return res.status(404).json({ error: 'feedback not found' })
    const gate = await allowance.consumeResidentTask(req.user!.id)
    if (!gate.ok) {
      return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
    }
    res.json(await actions.retryTaskFeedback(canvasId, req.params.id, req.user!.name))
  })
}
