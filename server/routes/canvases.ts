import { agentPresences } from '../realtime/presence.ts'
import { loadCanvas, loadCanvasContent } from '../middleware/canvasLoading.ts'
import { landingPageOf } from '../componentLibrary.ts'
import { withWireComponents } from '../../shared/components.ts'
import express from 'express'
import { inArray } from 'drizzle-orm'
import { store } from '../store.ts'
import * as actions from '../actions.ts'
import { avatarUrl } from '../../shared/avatar.ts'
import {
  canManageCanvas,
  canvasAccessFor,
  canvasesFor,
  canvasesAllowing,
  listedCanvasesFor,
  hasDurableCanvasAccess,
  mayFileIn,
  ownsCanvas,
} from '../access.ts'
import { isLinkAccess } from '../../shared/canvasRole.ts'
import { parseListing, publishableFrames } from '../community.ts'
import * as workspaces from '../workspaces.ts'
import * as folders from '../folders.ts'
import { afterCommit } from '../journal.ts'
import { db } from '../db/index.ts'
import * as authSchema from '../db/auth-schema.ts'
import * as persist from '../db/persist.ts'
import { reportError } from '../errorReports.ts'
import { teamOfCanvas } from '../customAgents.ts'
import { activeAgentTasks } from '../../shared/agentActivity.ts'
import { ACTIVITY_SHOWN } from '../../shared/types.ts'
import * as userEvents from '../userEvents.ts'
import { ROLE_DENIED, requireCanvas, userActor } from '../middleware/canvasAccess.ts'
import { sharingClosed } from '../realtime/access.ts'

export function mountCanvasesRoutes(app: express.Express) {
  /* Background desktop tabs need only the same working signal as the
     presence pill. Never load canvas content or return agents' statuses. */
  app.post('/api/desktop/working-canvases', async (req, res) => {
    const ids: unknown = req.body?.canvasIds
    if (!Array.isArray(ids) || ids.length > 100 || !ids.every((id) => typeof id === 'string')) {
      res.status(400).json({ error: 'Expected up to 100 canvas IDs' })
      return
    }
    const visible = await canvasesAllowing(req.user!.id, ids)
    res.json([...visible].filter((id) => [...(agentPresences.get(id)?.values() ?? [])].some((agent) => agent.status)))
  })

  app.get('/api/canvases', async (req, res) => {
    const list = await listedCanvasesFor(req.user!.id)
    /* the people on each canvas (owner first, then invited members) resolve
     to names in one query — the home tiles wear them as an avatar stack */
    const peopleIds = new Set(list.flatMap(({ people }) => people))
    const [rows, work] = await Promise.all([
      peopleIds.size
        ? db
            .select({ id: authSchema.user.id, name: authSchema.user.name, image: authSchema.user.image })
            .from(authSchema.user)
            .where(inArray(authSchema.user.id, [...peopleIds]))
        : [],
      actions.agentWorkOf(list.map(({ meta }) => meta.id)),
    ])
    const users = new Map<string, { name: string; image: string | null }>(rows.map((r) => [r.id, r]))
    res.json(
      list.map(({ meta: c, people }) => {
        const { agents, active } = work.get(c.id) ?? { agents: [], active: [] }
        return {
          ...c,
          people: people.map((id) => ({
            id,
            name: users.get(id)?.name ?? 'Unknown',
            image: avatarUrl(users.get(id)?.image),
          })),
          agents: agents.slice(0, 8),
          activeTasks: activeAgentTasks(active),
        }
      }),
    )
  })

  /* A workspace canvas needs membership and a workspace that may still grow —
   the 402 is what every client turns into the upgrade modal. */
  function requireGrowableWorkspace(req: express.Request, res: express.Response, workspaceId: string) {
    const ws = workspaces.getWorkspace(workspaceId)
    if (!ws || !workspaces.isWorkspaceMember(ws.id, req.user!.id)) {
      res.status(404).json({ error: 'workspace not found' })
      return null
    }
    if (!workspaces.isActive(ws)) {
      workspaces.planRequired(res, ws)
      return null
    }
    return ws
  }

  /* Where a new canvas of this person's goes when they name no workspace: their
   personal space, unless a workspace of theirs keeps every canvas (personal
   canvases off). Null when the answer was sent (two such workspaces, or one
   that cannot grow). */
  function newCanvasHome(req: express.Request, res: express.Response): { workspaceId?: string } | null {
    const home = workspaces.personalCanvasHome(req.user!.id)
    if (home === 'ambiguous') {
      res.status(400).json({
        error: 'personal_canvases_off',
        message: 'your workspaces keep every canvas: say which workspace this one goes in',
      })
      return null
    }
    if (!home) return {}
    return requireGrowableWorkspace(req, res, home.workspaceId) ? home : null
  }

  app.post('/api/canvases', async (req, res) => {
    const name = String(req.body?.name || 'Untitled canvas')
    const folderId = typeof req.body?.folderId === 'string' ? req.body.folderId : undefined
    const folder = folderId ? folders.getFolder(folderId) : undefined
    if (folderId && !folder) return res.status(404).json({ error: 'folder not found' })
    const named = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : folder?.workspaceId
    const place = named ? { workspaceId: named } : newCanvasHome(req, res)
    if (!place) return
    const { workspaceId } = place
    if (workspaceId && !requireGrowableWorkspace(req, res, workspaceId)) return
    if (
      folder &&
      (folder.workspaceId !== workspaceId || !(await mayFileIn(req.user!.id, folder.workspaceId, folder.id)))
    )
      return res.status(403).json({ error: 'you cannot add canvases to that folder' })
    res.json(withWireComponents(await store.createStoredCanvas(name, req.user!.id, workspaceId, folder?.id)))
  })

  app.post('/api/canvases/:id/duplicate', loadCanvas, async (req, res) => {
    const source = store.getCanvas(req.params.id)
    if (!source) return res.status(404).json({ error: 'not found' })
    if (!(await hasDurableCanvasAccess(req.user!.id, source))) return res.status(403).json({ error: 'access denied' })
    /* a copy stays beside its source (its folder, or the workspace's top level)
     when the copier is a member who may add there and the workspace may still
     take canvases; otherwise it goes where their new canvases go */
    const sourceWs = source.workspaceId ? workspaces.getWorkspace(source.workspaceId) : undefined
    const besideSource =
      sourceWs && workspaces.isActive(sourceWs) && (await mayFileIn(req.user!.id, sourceWs.id, source.folderId))
        ? { workspaceId: sourceWs.id, ...(source.folderId ? { folderId: source.folderId } : {}) }
        : undefined
    /* a folder's canvas copied by someone who cannot add to that folder (invited
     to the one canvas) goes nowhere more people see it than the folder lets:
     their personal space, or, where their workspace keeps every canvas, nowhere */
    const outOfFolder = !besideSource && !!sourceWs && !!source.folderId
    if (outOfFolder && workspaces.personalCanvasHome(req.user!.id) !== null)
      return res.status(403).json({
        error: 'folder_copy_refused',
        message: 'this canvas is in a folder you cannot add to, and your workspace keeps every canvas',
      })
    const place = besideSource ?? (outOfFolder ? {} : newCanvasHome(req, res))
    if (!place) return
    try {
      const copy = await store.duplicateCanvas(source.id, req.user!.id, req.user!.name, place)
      res.json(copy && withWireComponents(copy))
    } catch (error) {
      reportError(error, { where: 'canvas.duplicate', req })
      res.status(500).json({ error: 'could not duplicate canvas' })
    }
  })

  app.get('/api/canvases/:id', loadCanvas, async (req, res) => {
    const found = store.getCanvas(req.params.id)
    if (!found) return res.status(404).json({ error: 'not found' })
    /* the caller's own role rides along, so the editor knows to go read-only: one read for both */
    const { role, approver } = await canvasAccessFor(req.user!.id, found)
    if (!role) return res.status(403).json({ error: ROLE_DENIED.view })
    const c = store.getCanvas(req.params.id)
    if (!c) return res.status(404).json({ error: 'not found' })
    res.json({
      ...withWireComponents(c),
      role,
      approver,
      landingPageId: landingPageOf(c),
      team: teamOfCanvas(c),
      frameStatuses: workspaces.frameStatusesOf(c.workspaceId),
    })
  })

  /* The statuses a canvas's frames can be in: its workspace's, or the defaults.
   The automation editor reads them for the canvas an approval trigger watches. */
  app.get('/api/canvases/:id/frame-statuses', loadCanvasContent, async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'view')
    if (c) res.json({ statuses: workspaces.frameStatusesOf(c.workspaceId) })
  })

  /* A workspace's admins can keep its canvases to the team (Workspace → General →
   Link sharing): no share link for anyone, no Community listing. */
  const LINK_SHARING_OFF = 'this workspace’s admins have turned off sharing outside the workspace'

  /* Community gallery listing — the owner's call alone, like link access.
   PUT both lists and re-describes; DELETE takes it down. */

  app.put('/api/canvases/:id/publish', loadCanvas, async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'edit')
    if (!c) return
    if (!(await ownsCanvas(req.user!.id, c)))
      return res.status(403).json({ error: 'only the owner can publish a canvas' })
    if (!workspaces.linkSharingAllowed(c.workspaceId))
      return res.status(403).json({ error: LINK_SHARING_OFF, code: 'link_sharing_off' })
    if (!publishableFrames(c).length) return res.status(400).json({ error: 'add a frame before publishing' })
    const listing = parseListing(req.body)
    if (typeof listing === 'string') return res.status(400).json({ error: listing })
    /* stored before it answers: the gallery lists from the rows */
    const published = await store.listCanvas(c.id, listing)
    if (!published) return res.status(404).json({ error: 'canvas not found' })
    res.json({ publishedAt: published.publishedAt, description: published.description, category: published.category })
  })

  app.delete('/api/canvases/:id/publish', loadCanvas, async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'edit')
    if (!c) return
    if (!(await ownsCanvas(req.user!.id, c)))
      return res.status(403).json({ error: 'only the owner can unpublish a canvas' })
    if (!(await store.listCanvas(c.id, null))) return res.status(404).json({ error: 'canvas not found' })
    res.json({ ok: true })
  })

  /* Move a canvas into a workspace (its owner, who must be a member, while it
   may grow) or back out to its owner's personal space (the owner, or a
   workspace admin). Moving is an access change, not an edit: every member
   of the target workspace can open it from now on. */
  app.put('/api/canvases/:id/workspace', loadCanvas, async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'edit')
    if (!c) return
    const target = req.body?.workspaceId
    if (target !== null && typeof target !== 'string')
      return res.status(400).json({ error: 'workspaceId must be a workspace id or null' })
    if (!(await canManageCanvas(req.user!.id, c)))
      return res.status(403).json({ error: 'only the canvas owner or a workspace admin can move it' })
    if (target === null && c.workspaceId && workspaces.getWorkspace(c.workspaceId)?.personalCanvases === 'off')
      return res.status(403).json({
        error: 'personal_canvases_off',
        message: 'this workspace keeps every canvas: it cannot move to a personal space',
      })
    if (target !== null) {
      if (target === c.workspaceId) return res.json({ ok: true })
      /* an admin's say over a workspace canvas ends at moving it out: re-homing
       it into another workspace — one the owner may not even belong to — is
       the owner's call alone */
      if (c.ownerId !== req.user!.id)
        return res.status(403).json({ error: 'only the canvas owner can move it into a workspace' })
      if (!requireGrowableWorkspace(req, res, target)) return
    }
    /* filed in a workspace that keeps its canvases to the team: the link and
     the gallery listing go in the same write, as they did for the canvases already there */
    const closed =
      !workspaces.linkSharingAllowed(target ?? undefined) && (!!c.linkAccess || c.publishedAt !== undefined)
    await store.setWorkspace(c.id, target ?? undefined, closed)
    if (closed) afterCommit(() => void sharingClosed(c.id))
    res.json({ ok: true })
  })

  /* File a canvas in a folder of its workspace, or (null) on its top level.
   Who sees it follows the folder, so it takes the canvas's owner or a workspace
   admin, and the right to add canvases where it goes. */
  /* "Set as thumbnail": the frame dashboards preview the canvas by; null resets
   it to automatic selection (shared/canvasPreview.ts). */
  app.put('/api/canvases/:id/thumbnail', loadCanvasContent, async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'edit')
    if (!c) return
    const frameId: unknown = req.body?.frameId
    if (frameId !== null && typeof frameId !== 'string')
      return res.status(400).json({ error: 'frameId must be a frame id or null' })
    const saved = actions.setCanvasThumbnail(c.id, frameId, userActor(req))
    if (!saved) return res.status(404).json({ error: 'no such frame on this canvas' })
    res.json({ thumbnailFrameId: saved.thumbnailFrameId ?? null })
  })

  app.put('/api/canvases/:id/folder', loadCanvas, async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'edit')
    if (!c) return
    const target: unknown = req.body?.folderId
    if (target !== null && typeof target !== 'string')
      return res.status(400).json({ error: 'folderId must be a folder id or null' })
    if (!c.workspaceId) return res.status(400).json({ error: 'only a workspace canvas goes in a folder' })
    if ((target ?? undefined) === c.folderId) return res.json({ ok: true })
    if (!(await canManageCanvas(req.user!.id, c)))
      return res.status(403).json({ error: 'only the canvas owner or a workspace admin can move it' })
    if (!(await mayFileIn(req.user!.id, c.workspaceId, target ?? undefined)))
      return res.status(403).json({ error: 'you cannot add canvases to that folder' })
    await store.setFolder(c.id, target ?? undefined)
    afterCommit(() => {
      userEvents.notifyUsers(workspaces.workspaceMemberIds(c.workspaceId!), { type: 'canvases' })
    })
    res.json({ ok: true })
  })

  app.post('/api/canvases/:id/claim', loadCanvas, async (req, res) => {
    const c = await store.claimCanvas(req.params.id, req.user!.id)
    if (!c) return res.status(409).json({ error: 'not found or already owned' })
    /* its new team is announced once the room is decided again (store.onAccessChanged) */
    res.json({ ok: true })
  })

  /* recent activity across all of the user's canvases, for the home dashboard */
  app.get('/api/home/activity', async (req, res) => {
    const names = new Map((await canvasesFor(req.user!.id)).map((c) => [c.id, c.name]))
    const items = await persist.readRecentActivity([...names.keys()], 14)
    res.json(items.map((item) => ({ ...item, canvasName: names.get(item.canvasId) ?? '' })))
  })

  /* a canvas's newest activity lines, for its Activity tab: read from the table when shown, the
   lines that follow reach the room as they happen */
  app.get('/api/canvases/:id/activity', loadCanvasContent, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'view')
    if (!canvas) return
    res.json(await persist.readActivity(canvas.id, ACTIVITY_SHOWN))
  })

  app.delete('/api/canvases/:id', loadCanvas, async (req, res) => {
    const c = store.getCanvas(req.params.id)
    if (!c) return res.status(404).json({ error: 'not found' })
    /* only the owner (or an admin of its workspace) may delete; unclaimed
     (legacy) canvases are reachable only by direct link and must be claimed
     before they can be destroyed */
    if (!c.ownerId) return res.status(403).json({ error: 'claim it first' })
    if (!(await canManageCanvas(req.user!.id, c))) return res.status(403).json({ error: 'not yours' })
    await actions.deleteCanvas(c.id)
    res.json({ ok: true })
  })

  app.patch('/api/canvases/:id', loadCanvas, async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'edit')
    if (!c) return
    const { name, linkAccess } = req.body ?? {}
    /* the link policy is the owner's alone — collaborators can rename, not lock */
    if (linkAccess !== undefined) {
      if (!(await ownsCanvas(req.user!.id, c)))
        return res.status(403).json({ error: 'only the owner can change link access' })
      if (!isLinkAccess(linkAccess))
        return res.status(400).json({ error: 'linkAccess must be "none", "view", "comment" or "edit"' })
      if (linkAccess !== 'none' && !workspaces.linkSharingAllowed(c.workspaceId))
        return res.status(403).json({ error: LINK_SHARING_OFF, code: 'link_sharing_off' })
      await store.setLinkAccess(c.id, linkAccess)
    }
    if (typeof name === 'string' && name.trim()) {
      const actor = userActor(req)
      actions.renameCanvas(c.id, name.trim(), actor)
    }
    res.json({ ok: true })
  })
}
