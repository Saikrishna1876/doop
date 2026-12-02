import { loadFrame, loadFrameCanvas, loadNewFramePage, loadStackFrames } from '../middleware/canvasLoading.ts'
import { validated } from '../validated.ts'
import { updateFrameMetaWithFit } from '../frameFit.ts'
import { frameCreateSchema, framePatchSchema } from '../frameSchemas.ts'
import { MAX_STACK_WRITES, type StackWrite } from '../../shared/frameStack.ts'
import { normalizeRotation } from '../../shared/frameRotation.ts'
import express from 'express'
import { store } from '../store.ts'
import * as actions from '../actions.ts'
import { captureFeature } from '../featureEvents.ts'
import { canApproveCanvas } from '../access.ts'
import { isSignOff, requestedStatus } from '../../shared/frameStatuses.ts'
import * as persist from '../db/persist.ts'
import { runCanvasWrite } from '../canvasWrites.ts'
import { composedHtml } from '../frameCompose.ts'
import { writeRoute, versionCheck } from '../middleware/errors.ts'
import { requireCanvas, userActor, requireFrame } from '../middleware/canvasAccess.ts'
import { componentRoute } from '../middleware/components.ts'

export function mountFramesRoutes(app: express.Express) {
  app.post(
    '/api/canvases/:id/frames',
    loadNewFramePage,
    writeRoute(async (req, res) => {
      if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
      const body = validated(res, frameCreateSchema, req.body)
      if (!body) return
      const { name, pageId, x, y, width, height, heightMode, html, hidden, locked, z, rotation } = body
      if (pageId !== undefined && !store.getCanvas(req.params.id)?.pages?.some((p) => p.id === pageId))
        return res.status(400).json({ error: 'page not found' })
      const actor = userActor(req)
      /* `hidden`, `locked` and `z` let undo bring a deleted frame back as it was */
      const frame = await runCanvasWrite(req.params.id, {
        type: 'create-frame',
        input: {
          name: String(name || 'Frame'),
          pageId,
          x,
          y,
          width,
          height,
          heightMode,
          html,
          hidden: hidden === true,
          locked: locked === true,
          z,
          rotation: normalizeRotation(rotation),
        },
        actor,
      })
      if (!frame) return res.status(404).json({ error: 'canvas not found' })
      res.json(frame)
    }),
  )

  /* the Layers panel's stacking order for several frames at once: all of
   them or none */
  app.put(
    '/api/canvases/:id/stack',
    loadStackFrames,
    writeRoute(async (req, res) => {
      if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
      const writes: unknown = req.body?.frames
      if (
        !Array.isArray(writes) ||
        writes.length === 0 ||
        writes.length > MAX_STACK_WRITES ||
        !writes.every((w) => typeof w?.id === 'string' && Number.isFinite(w?.z))
      )
        return res.status(400).json({ error: 'frames must be a list of { id, z }' })
      const frames = await runCanvasWrite(req.params.id, {
        type: 'restack-frames',
        frames: writes.map((w: StackWrite) => ({ id: w.id, z: w.z })),
        actor: userActor(req),
      })
      if (!frames) return res.status(404).json({ error: 'frame not found' })
      res.json(frames)
    }),
  )

  app.patch(
    '/api/frames/:id',
    loadFrame,
    writeRoute(async (req, res) => {
      const current = await requireFrame(req, res, req.params.id, 'edit', req.body?.expectedUpdatedAt)
      if (!current) return
      const body = validated(res, framePatchSchema, req.body)
      if (!body) return
      const { actor: _ignored, expectedUpdatedAt: _version, ...patch } = body
      const actor = userActor(req)
      if (
        patch.pageId !== undefined &&
        !store.getCanvas(store.getFrame(req.params.id)!.canvasId)?.pages?.some((p) => p.id === patch.pageId)
      )
        return res.status(400).json({ error: 'page not found' })
      const allowed = ['name', 'pageId', 'x', 'y', 'width', 'height', 'heightMode', 'html'] as const
      const clean: Record<string, unknown> = {}
      for (const k of allowed) if (patch[k] !== undefined) clean[k] = patch[k]
      /* the eye in the Layers panel: anything but a literal true shows the frame */
      if (patch.hidden !== undefined) clean.hidden = patch.hidden === true
      if (patch.locked !== undefined) clean.locked = !!patch.locked
      /* the stacking order the Layers panel sets */
      if (patch.z !== undefined) clean.z = patch.z
      /* a turn about the centre, stored in (-180, 180]; null or 0 straightens */
      if (patch.rotation !== undefined) clean.rotation = normalizeRotation(patch.rotation)
      // A mode change alone measures before saving. Combined edits refit after the write.
      if (clean.heightMode === 'hug' && current.heightMode !== 'hug' && Object.keys(clean).length === 1) {
        const canvas = store.getCanvas(current.canvasId)!
        const { ifUpdatedAt } = versionCheck(body.expectedUpdatedAt)
        const fitted = await updateFrameMetaWithFit(canvas, current.id, {}, 'height', actor, ifUpdatedAt)
        return fitted.ok ? res.json(fitted.value.frame) : res.status(422).json({ error: fitted.error })
      }
      const frame = await runCanvasWrite(current.canvasId, {
        type: 'write-frame',
        frameId: req.params.id,
        patch: clean,
        actor,
        /* checked above for a quick answer, and again by the host as it writes */
        ...versionCheck(body.expectedUpdatedAt),
      })
      if (!frame) return res.status(404).json({ error: 'frame not found' })
      res.json(frame)
    }),
  )

  app.post(
    '/api/frames/:id/instances',
    loadFrameCanvas,
    writeRoute(async (req, res) => {
      const current = await requireFrame(req, res, req.params.id, 'edit')
      if (!current) return
      const body = req.body ?? {}
      await componentRoute(res, () =>
        runCanvasWrite(current.canvasId, {
          type: 'insert-instance',
          input: {
            frameId: current.id,
            component: String(body.component ?? ''),
            props: body.props,
            target: body.target,
            position: body.position,
          },
          actor: userActor(req),
        }),
      )
    }),
  )

  app.patch(
    '/api/frames/:id/instances',
    loadFrameCanvas,
    writeRoute(async (req, res) => {
      const current = await requireFrame(req, res, req.params.id, 'edit')
      if (!current) return
      const changes = Array.isArray(req.body?.changes) ? req.body.changes : []
      await componentRoute(res, () =>
        runCanvasWrite(current.canvasId, {
          type: 'change-instances',
          frameId: current.id,
          changes,
          actor: userActor(req),
        }),
      )
    }),
  )

  /* A frame's status. `statusId` names one of the canvas's statuses (its
   workspace's, shared/frameStatuses.ts); the older `status: ready_for_dev |
   draft` is read as the first approved / first draft status. */
  app.put(
    '/api/frames/:id/approval',
    loadFrame,
    writeRoute(async (req, res) => {
      const current = await requireFrame(req, res, req.params.id, 'edit', req.body?.expectedUpdatedAt)
      if (!current) return
      const canvas = store.getCanvas(current.canvasId)
      if (!canvas || !(await canApproveCanvas(req.user!.id, canvas)))
        return res.status(403).json({ error: 'not_approver', message: 'only approvers can approve frames here' })
      const { status, statusId, expectedUpdatedAt } = req.body ?? {}
      if (expectedUpdatedAt === undefined)
        return res.status(400).json({ error: 'expectedUpdatedAt is required to set the reviewed version’s status' })
      const target = requestedStatus(actions.frameStatusesFor(current.canvasId), { statusId, status })
      if (!target) return res.status(400).json({ error: 'statusId must be one of this canvas’s frame statuses' })
      if (isSignOff(target.category) && actions.isFrameStreaming(current.id))
        return res.status(409).json({ error: 'Wait for the design to finish before signing it off.' })
      res.json(
        await runCanvasWrite(current.canvasId, {
          type: 'set-approval',
          frameId: current.id,
          status: target,
          user: { id: req.user!.id, name: req.user!.name },
          ...versionCheck(expectedUpdatedAt),
        }),
      )
    }),
  )

  app.post(
    '/api/frames/:id/append',
    loadFrame,
    writeRoute(async (req, res) => {
      const current = await requireFrame(req, res, req.params.id, 'edit')
      if (!current) return
      const { html_chunk, start, done } = req.body ?? {}
      const actor = userActor(req)
      const appended = await runCanvasWrite(current.canvasId, {
        type: 'append-frame-html',
        frameId: req.params.id,
        chunk: String(html_chunk ?? ''),
        actor,
        start: !!start,
        done: !!done,
      })
      if (!appended.ok) return res.status(404).json({ error: 'frame not found' })
      res.json({ ok: true, htmlBytes: appended.frame.html.length })
    }),
  )

  app.delete(
    '/api/frames/:id',
    loadFrameCanvas,
    writeRoute(async (req, res) => {
      const current = await requireFrame(req, res, req.params.id, 'edit', req.body?.expectedUpdatedAt)
      if (!current) return
      const actor = userActor(req)
      const frame = await runCanvasWrite(current.canvasId, {
        type: 'delete-frame',
        frameId: req.params.id,
        actor,
        ...versionCheck(req.body?.expectedUpdatedAt),
      })
      if (!frame) return res.status(404).json({ error: 'frame not found' })
      res.json({ ok: true })
    }),
  )

  /* design history: the states a frame had before later edits replaced them,
   newest first and without HTML; one version in full; restore (same
   permission model as editing — anyone with access to the canvas) */
  app.get('/api/frames/:id/versions', loadFrame, async (req, res) => {
    if (!(await requireFrame(req, res, req.params.id, 'view'))) return
    res.json(await persist.listFrameVersions(req.params.id))
  })

  app.get('/api/frames/:id/versions/:versionId', loadFrame, async (req, res) => {
    const frame = await requireFrame(req, res, req.params.id, 'view')
    if (!frame) return
    const version = await persist.getFrameVersion(req.params.id, req.params.versionId)
    if (!version) return res.status(404).json({ error: 'version not found' })
    /* an older version can hold instances made from an earlier revision of their component */
    await store.loadRevisions(frame.canvasId)
    /* a preview is shown as a document of its own: the canvas's styles as they are now
     (a version keeps the frame's source, not what the canvas supplied then) */
    /* stored as a frame's row is, its instances as references: rendered from the components
     as they are now, like the styles */
    const html = store.wakeHtml(frame.canvasId, version.html, frame.id)
    res.json({ ...version, html: composedHtml(frame.canvasId, html) })
  })

  app.post(
    '/api/frames/:id/versions/:versionId/restore',
    loadFrame,
    writeRoute<{ id: string; versionId: string }>(async (req, res) => {
      const current = await requireFrame(req, res, req.params.id, 'edit')
      if (!current) return
      const actor = userActor(req)
      const restored = await runCanvasWrite(current.canvasId, {
        type: 'restore-version',
        frameId: req.params.id,
        versionId: req.params.versionId,
        actor,
      })
      if (restored === null) return res.status(404).json({ error: 'version not found' })
      if (!restored) return res.status(404).json({ error: 'frame not found' })
      captureFeature(req.user!.id, 'frame_version_restored', 'ui', { canvas_id: restored.frame.canvasId })
      res.json(restored)
    }),
  )
}
