import { loadCanvas, loadCanvasContent } from '../middleware/canvasLoading.ts'
import {
  componentDetail,
  findComponent,
  importableEntry,
  libraryEntry,
  consumersAmong,
  libraryConsumers,
  libraryStatus,
  mayPublishFrom,
  publishToLibrary,
  unpublishFromLibrary,
  usageOf,
} from '../componentActions.ts'
import {
  isLibrary,
  libraryBlock,
  librariesForCanvas,
  librariesOfWorkspace,
  originOf,
  snapshotAsDef,
  workspaceCanvases,
} from '../componentLibrary.ts'
import { z } from 'zod'
import { previewDocument } from '../componentPreview.ts'
import { codeSchema, propSchema } from '../componentTools.ts'
import { validated } from '../validated.ts'
import { activeComponents } from '../../shared/components.ts'
import express from 'express'
import { store } from '../store.ts'
import { captureFeature } from '../featureEvents.ts'
import { canEditCanvas, canvasRole, canvasesAllowing, canvasesFor, canvasesHeld } from '../access.ts'
import { roleAllows } from '../../shared/canvasRole.ts'
import * as workspaces from '../workspaces.ts'
import * as billing from '../billing.ts'
import { readableSources, runCanvasWrite } from '../canvasWrites.ts'
import { updateLibraryConsumers } from '../libraryUpdates.ts'
import type { Canvas } from '../../shared/types.ts'
import { userActor, requireCanvas } from '../middleware/canvasAccess.ts'
import { componentRoute, componentRefusal, type ComponentParams } from '../middleware/components.ts'
import { writeRoute } from '../middleware/errors.ts'

export function mountComponentsRoutes(app: express.Express) {
  /* Components. Reads are for anyone who can see the canvas; everything else edits it. */
  function componentContext(req: express.Request, canvas: Canvas) {
    return { canvas, actor: userActor(req) }
  }

  /* The REST bodies, typed like the MCP tools' input (the same zod pieces), so a
   malformed field is a 400 and never reaches the engine; `head` is a library
   pull's alone and is not accepted here. */
  const componentCreateSchema = z.object({
    name: z.string().max(200).optional(),
    description: z.string().max(2000).optional(),
    props: z.array(propSchema).optional(),
    code: codeSchema.optional(),
    frameId: z.string().optional(),
    element: z.string().optional(),
    autoProps: z.boolean().optional(),
    html: z.string().optional(),
    css: z.string().optional(),
    width: z.number().optional(),
    height: z.number().optional(),
  })

  const libraryPublishSchema = z.object({
    components: z.array(z.string().max(200)).max(500).optional(),
  })

  const componentPatchSchema = z.object({
    name: z.string().max(200).optional(),
    description: z.string().max(2000).optional(),
    props: z.array(propSchema).optional(),
    code: codeSchema.nullable().optional(),
    html: z.string().optional(),
    css: z.string().optional(),
    find: z.string().optional(),
    replace: z.string().optional(),
    expectedRev: z.number().optional(),
  })

  app.get('/api/canvases/:id/components', loadCanvas, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'view')
    if (!canvas) return
    /* each one's earlier revisions are listed with it */
    await store.loadRevisions(canvas.id)
    /* the components in use; the soft-deleted ride along in the canvas itself (canvas.components) */
    res.json(activeComponents(canvas.components).map((def) => componentDetail(canvas, def)))
  })

  /* what this canvas can take components from: its workspace's published libraries
   first (`library`, read from their snapshots), then every other canvas this
   person can read, newest edit first, as a linked copy. A canvas with no
   components is listed too (the panel shows it greyed), so the list reads like
   Home. Importing takes edit, and this walks every canvas the person can read,
   so a viewer gets no such scan */
  app.get('/api/canvases/:id/component-libraries', loadCanvasContent, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const shared = librariesForCanvas(canvas)
    const sharedIds = new Set(shared.map((library) => library.canvasId))
    const others = (await canvasesFor(req.user!.id))
      .filter((meta) => meta.id !== canvas.id && !sharedIds.has(meta.id))
      .sort((a, b) => b.updatedAt - a.updatedAt)
    res.json([
      ...shared.map((library) => ({
        id: library.canvasId,
        name: library.name,
        library: true,
        components: library.components.map((entry) => ({ ...libraryEntry(entry), instances: 0 })),
      })),
      ...others.flatMap((meta) => {
        const other = store.getCanvas(meta.id)
        if (!other) return []
        return [
          {
            id: other.id,
            name: other.name,
            updatedAt: meta.updatedAt,
            ...(meta.previewFrameId ? { previewFrameId: meta.previewFrameId } : {}),
            ...(meta.shared ? { shared: true } : {}),
            components: activeComponents(other.components).map((def) => ({ ...importableEntry(def), instances: 0 })),
          },
        ]
      }),
    ])
  })

  /* this canvas and the workspace library: whether it may have one (and what is
   in the way), what it has published, and which of its linked components have
   a newer published state waiting to be pulled */
  app.get('/api/canvases/:id/library', loadCanvas, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'view')
    if (!canvas) return
    const block = libraryBlock(canvas)
    /* as a library: the canvases still on an older publication, among those this person can
     open. A canvas that has published nothing has none behind it, and is not asked */
    const behind = (isLibrary(canvas.id) ? await libraryConsumers(canvas) : []).filter(
      (consumer) => consumer.update_waiting,
    )
    const visible = await canvasesAllowing(
      req.user!.id,
      behind.map((consumer) => consumer.canvas_id),
    )
    res.json({
      billing: billing.billingEnabled(),
      entitled: !block,
      ...(block ? { blocked: block.reason } : {}),
      ...(canvas.workspaceId ? { workspaceId: canvas.workspaceId } : {}),
      /* the workspace's publish setting, for this viewer; editing the canvas is a separate question */
      canPublish: mayPublishFrom(canvas, req.user?.id),
      ...libraryStatus(canvas),
      updates: activeComponents(canvas.components).flatMap((def) => {
        const origin = originOf(canvas, def)
        return origin && def.source && origin.rev > def.source.rev
          ? [{ id: def.id, name: def.name, instances: usageOf(canvas, def.id).instances }]
          : []
      }),
      behind: behind.flatMap((consumer) =>
        consumer.update_waiting && visible.has(consumer.canvas_id)
          ? [{ id: consumer.canvas_id, name: consumer.canvas_name, components: consumer.update_waiting }]
          : [],
      ),
    })
  })

  app.post('/api/canvases/:id/library/publish', loadCanvas, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const body = validated(res, libraryPublishSchema, req.body ?? {})
    if (!body) return
    componentRoute(res, () => {
      const result = publishToLibrary(canvas.id, body.components, userActor(req), req.user!.id)
      captureFeature(req.user!.id, 'library_published', 'ui', {
        canvas_id: canvas.id,
        published: result.published.length,
        removed: result.removed.length,
      })
      return result
    })
  })

  /* update everywhere: pull this library's latest publication into every canvas of
   the workspace using it. Its own request, never part of a publish; it changes only
   canvases this person may edit and answers with what it did, canvas by canvas */
  app.post(
    '/api/canvases/:id/library/update-consumers',
    loadCanvas,
    writeRoute(async (req, res) => {
      const canvas = await requireCanvas(req, res, req.params.id, 'edit')
      if (!canvas) return
      const userId = req.user!.id
      const canRead = async (id: string) => roleAllows(await canvasRole(userId, { id }), 'view')
      /* each canvas's edit right is read as the walk reaches it: access lost meanwhile counts */
      const canEdit = async (id: string) => {
        const other = store.getCanvas(id)
        return !!other && (await canEditCanvas(userId, other))
      }
      try {
        const report = await updateLibraryConsumers(canvas.id, userActor(req), {
          canEdit,
          canRead,
          publisherId: userId,
        })
        captureFeature(userId, 'library_updated_everywhere', 'ui', {
          canvas_id: canvas.id,
          canvases: report.canvases.length,
          skipped: report.skipped.length,
        })
        res.json(report)
      } catch (error) {
        /* the same answers as its neighbours: 402 for the plan, 400 for a refusal. Anything
         else goes on to `undoRequest`, which undoes what the request changed before the
         error handlers answer it (it failed before any canvas was updated) */
        if (!componentRefusal(res, error)) {
          console.error(`[library] could not update the canvases using ${canvas.id}:`, error)
          throw error
        }
      }
    }),
  )

  /* stop sharing: the named components, or the whole library */
  app.delete('/api/canvases/:id/library', loadCanvas, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const body = validated(res, libraryPublishSchema, req.body ?? {})
    if (!body) return
    componentRoute(res, () => unpublishFromLibrary(canvas.id, body.components, userActor(req), req.user!.id))
  })

  /* a workspace's libraries, for its own page: members only, like its fonts */
  app.get('/api/workspaces/:id/libraries', async (req, res) => {
    if (!workspaces.isWorkspaceMember(req.params.id, req.user!.id))
      return res.status(404).json({ error: 'workspace not found' })
    /* a library serves the canvases of its workspace: those are the ones asked what they use.
     One that cannot be read just now is not counted */
    const inWorkspace = await workspaceCanvases(req.params.id)
    /* the ones this person can open: a library in a private folder is listed to the people inside */
    const libraries = librariesOfWorkspace(req.params.id)
    const held = await canvasesHeld(
      req.user!.id,
      libraries.map((library) => library.canvasId),
      'view',
    )
    res.json(
      libraries.flatMap((library) => {
        const source = store.getCanvas(library.canvasId)
        if (!source || !held.has(library.canvasId)) return []
        return [
          {
            id: library.canvasId,
            name: library.name,
            components: library.components.length,
            publishedAt: Math.max(...library.components.map((entry) => entry.publishedAt)),
            usedBy: inWorkspace.filter((other) =>
              (other.components ?? []).some((def) => def.source?.library && def.source.canvasId === library.canvasId),
            ).length,
            /* how many of them are on an older publication: what "Update everywhere" would reach */
            behind: consumersAmong(source, inWorkspace).filter((consumer) => consumer.update_waiting).length,
          },
        ]
      }),
    )
  })

  app.post(
    '/api/canvases/:id/components',
    loadCanvas,
    writeRoute(async (req, res) => {
      const canvas = await requireCanvas(req, res, req.params.id, 'edit')
      if (!canvas) return
      const { actor } = componentContext(req, canvas)
      const body = validated(res, componentCreateSchema, req.body)
      if (!body) return
      await componentRoute(res, async () => {
        if (typeof body.html === 'string') {
          const created = await runCanvasWrite(canvas.id, {
            type: 'create-component',
            from: { kind: 'html', ...body, html: body.html, props: body.props as never, name: String(body.name ?? '') },
            actor,
          })
          return { component: created.component, converted: [] }
        }
        const { changed, ...created } = await runCanvasWrite(canvas.id, {
          type: 'create-component',
          from: {
            kind: 'element',
            name: String(body.name ?? ''),
            description: body.description,
            props: body.props as never,
            code: body.code,
            frameId: String(body.frameId ?? ''),
            element: String(body.element ?? ''),
            autoProps: body.autoProps,
          },
          actor,
        })
        /* what the editor needs to undo this as one step, as the write left it */
        return { ...created, frames: changed }
      })
    }),
  )

  app.post(
    '/api/canvases/:id/components/import',
    loadCanvas,
    writeRoute(async (req, res) => {
      const canvas = await requireCanvas(req, res, req.params.id, 'edit')
      if (!canvas) return
      const source = String(req.body?.sourceCanvasId ?? '')
      const origin = store.getCanvas(source)
      /* a workspace library goes by the canvas, like its fonts: whoever may edit here may use it */
      const shared = librariesForCanvas(canvas).some((library) => library.canvasId === source)
      if (!shared && (!origin || !roleAllows(await canvasRole(req.user!.id, origin), 'view')))
        return res.status(403).json({ error: 'this account cannot read that canvas' })
      await componentRoute(res, async () => {
        const { component: def } = await runCanvasWrite(canvas.id, {
          type: 'import-component',
          from: source,
          component: String(req.body?.component ?? ''),
          actor: userActor(req),
        })
        if (def.source?.library) captureFeature(req.user!.id, 'library_component_used', 'ui', { canvas_id: canvas.id })
        return def
      })
    }),
  )

  app.patch(
    '/api/canvases/:id/components/:componentId',
    loadCanvas,
    writeRoute<ComponentParams>(async (req, res) => {
      const canvas = await requireCanvas(req, res, req.params.id, 'edit')
      if (!canvas) return
      const body = validated(res, componentPatchSchema, req.body)
      if (!body) return
      await componentRoute(res, () =>
        runCanvasWrite(canvas.id, {
          type: 'update-component',
          component: req.params.componentId,
          input: { ...body, props: body.props as never },
          actor: userActor(req),
        }),
      )
    }),
  )

  app.delete(
    '/api/canvases/:id/components/:componentId',
    loadCanvas,
    writeRoute<ComponentParams>(async (req, res) => {
      const canvas = await requireCanvas(req, res, req.params.id, 'edit')
      if (!canvas) return
      await componentRoute(res, () =>
        runCanvasWrite(canvas.id, {
          type: 'delete-component',
          component: req.params.componentId,
          actor: userActor(req),
        }),
      )
    }),
  )

  /* a deleted component back in use (the `/restore` beside it puts a component back to an earlier revision) */
  app.post(
    '/api/canvases/:id/components/:componentId/undelete',
    loadCanvas,
    writeRoute<ComponentParams>(async (req, res) => {
      const canvas = await requireCanvas(req, res, req.params.id, 'edit')
      if (!canvas) return
      await componentRoute(res, () =>
        runCanvasWrite(canvas.id, {
          type: 'restore-component',
          component: req.params.componentId,
          actor: userActor(req),
        }),
      )
    }),
  )

  /* every instance of a component turned into plain markup, in the background queue */
  app.post(
    '/api/canvases/:id/components/:componentId/detach-instances',
    loadCanvas,
    writeRoute<ComponentParams>(async (req, res) => {
      const canvas = await requireCanvas(req, res, req.params.id, 'edit')
      if (!canvas) return
      await componentRoute(res, async () => {
        const { queued, instances, frames } = await runCanvasWrite(canvas.id, {
          type: 'detach-instances',
          component: req.params.componentId,
          actor: userActor(req),
        })
        return { queued, instances, frames }
      })
    }),
  )

  app.post(
    '/api/canvases/:id/components/:componentId/restore',
    loadCanvas,
    writeRoute<ComponentParams>(async (req, res) => {
      const canvas = await requireCanvas(req, res, req.params.id, 'edit')
      if (!canvas) return
      await componentRoute(res, () =>
        runCanvasWrite(canvas.id, {
          type: 'restore-component-version',
          component: req.params.componentId,
          rev: Number(req.body?.rev),
          actor: userActor(req),
        }),
      )
    }),
  )

  /* the revisions a component can be put back to, oldest first: what `init` and the
   `component` messages leave out, read when something shows them */
  app.get('/api/canvases/:id/components/:componentId/revisions', loadCanvasContent, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'view')
    if (!canvas) return
    await store.loadRevisions(canvas.id)
    const def = canvas.components?.find((candidate) => candidate.id === req.params.componentId)
    if (!def) return res.status(404).json({ error: 'component not found' })
    res.json({ rev: def.rev, revisions: def.history })
  })

  app.post(
    '/api/canvases/:id/components/:componentId/sync',
    loadCanvas,
    writeRoute<ComponentParams>(async (req, res) => {
      const canvas = await requireCanvas(req, res, req.params.id, 'edit')
      if (!canvas) return
      /* the canvases its components came from that this person may read */
      const userId = req.user!.id
      const readable = await readableSources(canvas.id, async (id) =>
        roleAllows(await canvasRole(userId, { id }), 'view'),
      )
      await componentRoute(res, async () => {
        const result = await runCanvasWrite(canvas.id, {
          type: 'sync-component',
          component: req.params.componentId,
          readable,
          actor: userActor(req),
        })
        if (result.updated && result.component.source?.library)
          captureFeature(req.user!.id, 'library_update_pulled', 'ui', { canvas_id: canvas.id })
        return result
      })
    }),
  )

  app.get('/api/canvases/:id/components/:componentId/preview', loadCanvas, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'view')
    if (!canvas) return
    /* ?library=<canvas>: a component the workspace library publishes, as published,
     for a canvas that does not use it yet */
    const libraryId = typeof req.query.library === 'string' ? req.query.library : ''
    if (libraryId) {
      const snapshot = librariesForCanvas(canvas)
        .find((library) => library.canvasId === libraryId)
        ?.components.find((entry) => entry.id === req.params.componentId)
      if (!snapshot) return res.status(404).json({ error: 'component not found' })
      return res.json(previewDocument(libraryId, snapshotAsDef(snapshot)))
    }
    const def = findComponent(canvas.id, req.params.componentId)
    if (!def) return res.status(404).json({ error: 'component not found' })
    res.json(previewDocument(canvas.id, def))
  })
}
