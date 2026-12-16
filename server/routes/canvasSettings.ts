import { loadCanvas, loadCanvasContent } from '../middleware/canvasLoading.ts'
import express from 'express'
import { fontsForCanvas } from '../fonts.ts'
import * as workspaces from '../workspaces.ts'
import { teamOfCanvas } from '../customAgents.ts'
import { skillsForCanvas } from '../skills.ts'
import type { AgentScope } from '../../shared/customAgents.ts'
import type { CanvasSkills } from '../../shared/skills.ts'
import { requireCanvas } from '../middleware/canvasAccess.ts'

export function mountCanvasSettingsRoutes(app: express.Express) {
  /* the custom agents a canvas's team has: its workspace's, or its owner's (the
   automation editor asks for a step's canvas) */
  app.get('/api/canvases/:id/agents', loadCanvasContent, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'view')
    if (canvas) res.json(teamOfCanvas(canvas))
  })

  /* the font library a canvas designs with: its workspace's, or its owner's */
  app.get('/api/canvases/:id/fonts', loadCanvasContent, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'view')
    if (canvas) res.json(fontsForCanvas(canvas))
  })

  /* the skills a request on this canvas can name, for the /handle menu. Only
   an editor can ask an agent for work (refuseAgentMention turns a commenter's
   @mention away), so the route needs edit; it sends handles and descriptions,
   never bodies.
   `addIn` is the scope this viewer may add a skill to (a member's workspace,
   an owner's own), else null. */
  app.get('/api/canvases/:id/skills', loadCanvas, async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const userId = req.user?.id
    const addIn: AgentScope | null = !userId
      ? null
      : canvas.workspaceId
        ? workspaces.isWorkspaceMember(canvas.workspaceId, userId)
          ? { workspaceId: canvas.workspaceId }
          : null
        : canvas.ownerId === userId
          ? { personal: true }
          : null
    res.json({
      skills: skillsForCanvas(canvas).map(({ handle, description }) => ({ handle, description })),
      addIn,
    } satisfies CanvasSkills)
  })
}
