import { MAX_CANVAS_NAME } from '../../../shared/pages.ts'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { store } from '../../store.ts'
import { TOOL_SHAPES } from '../../agentToolShapes.ts'
import { canvasesFor, folderAccess, folderRoleFor, mayFileIn } from '../../access.ts'
import * as workspaces from '../../workspaces.ts'
import * as folders from '../../folders.ts'
import { canvasOverview } from '../../canvasOverview.ts'
import { type ToolContext, agentName } from '../context.ts'
import { text, err } from '../responses.ts'
export function registerCanvasesTools(
  server: McpServer,
  {
    actorFrom,
    canvasFor,
    noCanvas,
    withFeedbackNotice,
    arrive,
    sharedHandler,
    previewMeta,
    withPreview,
    ownerId,
    owner,
  }: ToolContext,
) {
  server.registerTool(
    'list_canvases',
    {
      title: 'List canvases',
      description:
        "List the connected user's design canvases with their ids, names and frame counts — personal ones, ones shared with them, and every canvas in their workspaces (workspace_id / workspace_name set).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {},
    },
    /* '' matches no ownerId: a session without a user sees nothing */
    async () =>
      text(
        (await canvasesFor(ownerId ?? '')).map((m) => ({
          ...m,
          ...(m.workspaceId
            ? { workspace_id: m.workspaceId, workspace_name: workspaces.getWorkspace(m.workspaceId)?.name }
            : {}),
          /* count what get_canvas will actually return — demo frames are hidden from agents */
          frameCount: store.getCanvas(m.id)?.frames.filter((f) => !f.demo).length ?? m.frameCount,
          ...(m.folderId ? { folder_id: m.folderId, folder_name: folders.getFolder(m.folderId)?.name } : {}),
          guidelinesCount: store.getGuidelines(m.id).length,
        })),
      ),
  )

  server.registerTool(
    'list_folders',
    {
      title: 'List workspace folders',
      description:
        "List the folders of the connected user's workspaces that they may open: id, name, workspace, parent folder, and their role in it (view, comment, edit or approve). A new canvas goes in a folder with create_canvas's folder_id, which needs edit or approve, and an existing one with move_canvas; create_folder, update_folder and delete_folder add, rename and remove folders. What a folder holds is visible only to the people it is shared with.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        workspace_id: z.string().optional().describe('Only this workspace’s folders'),
      },
    },
    async ({ workspace_id }) => {
      const ids = workspaces.workspaceIdsFor(ownerId ?? '').filter((id) => !workspace_id || id === workspace_id)
      const theirs = await folderAccess(ownerId)
      return text(
        ids.flatMap((id) =>
          folders.foldersIn(id).flatMap((folder) => {
            const role = theirs.role(folder.id)
            if (!role) return []
            return [
              {
                id: folder.id,
                name: folder.name,
                workspace_id: id,
                workspace_name: workspaces.getWorkspace(id)?.name,
                ...(folder.parentId ? { parent_id: folder.parentId } : {}),
                role,
                can_add_canvases: theirs.mayFileIn(id, folder.id),
              },
            ]
          }),
        ),
      )
    },
  )

  /* ChatGPT shows this when several Doop accounts are connected — the
     `openai/profile` flag marks it as the one that tells them apart. */
  server.registerTool(
    'get_profile',
    {
      title: 'Get the connected account',
      description:
        'Return the Doop account this connection is signed in as (stable id and display name). Read-only; use it to confirm whose canvases you are working on.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      _meta: { 'openai/profile': true },
      inputSchema: {},
      outputSchema: { id: z.string(), name: z.string() },
    },
    async () => {
      if (!ownerId) return err('this connection is not signed in to a Doop account')
      const profile = { id: ownerId, name: owner ?? '' }
      return { content: [{ type: 'text' as const, text: JSON.stringify(profile) }], structuredContent: profile }
    },
  )

  server.registerTool(
    'create_canvas',
    {
      title: 'Create a canvas',
      description:
        'Create a new design canvas. Returns the canvas id, which is part of the shareable URL (/c/<id>). Pass workspace_id (from list_canvases) to create it inside a shared workspace, and folder_id (from list_folders) to file it in one of its folders, where only the people the folder is shared with see it. A workspace that keeps every canvas (no personal canvases) takes it when you pass neither.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        name: z.string().trim().min(1).max(MAX_CANVAS_NAME).describe('Canvas name'),
        workspace_id: z.string().optional().describe('Create inside this shared workspace'),
        folder_id: z.string().optional().describe('File it in this folder of the workspace (list_folders)'),
        agent_name: agentName.optional(),
      },
    },
    async ({ name, workspace_id: workspaceArg, folder_id: folderArg }) => {
      /* a client that fills in every optional field sends '' for one it leaves
         out: that is no workspace named, never a way round personal canvases off */
      const workspace_id = workspaceArg || undefined
      const folder_id = folderArg || undefined
      const folder = folder_id ? folders.getFolder(folder_id) : undefined
      if (folder_id && (!folder || !(await folderRoleFor(ownerId, folder.id))))
        return err(`no folder with id ${folder_id}`)
      if (folder && workspace_id && folder.workspaceId !== workspace_id)
        return err(`folder ${folder.id} is not in workspace ${workspace_id}`)
      const home = workspace_id || folder ? null : workspaces.personalCanvasHome(ownerId ?? '')
      if (home === 'ambiguous')
        return err(
          'your workspaces keep every canvas (no personal canvases): pass workspace_id to say which one this goes in (list_canvases shows them)',
        )
      const workspaceId = workspace_id ?? folder?.workspaceId ?? home?.workspaceId
      if (workspaceId) {
        const ws = workspaces.getWorkspace(workspaceId)
        if (!ws || !workspaces.isWorkspaceMember(ws.id, ownerId)) return err(`no workspace with id ${workspaceId}`)
        if (!workspaces.isActive(ws))
          return err(`workspace "${ws.name}" needs a Team plan before canvases can be added`)
      }
      if (folder && !(await mayFileIn(ownerId, folder.workspaceId, folder.id)))
        return err(`this account may only view the folder "${folder.name}": it cannot add canvases there`)
      /* owned by the connecting user — an ownerless canvas would be invisible
         on every dashboard (and was once visible on all of them) */
      const canvas = await store.createStoredCanvas(name, ownerId, workspaceId, folder?.id)
      return text({
        id: canvas.id,
        name: canvas.name,
        url: `/c/${canvas.id}`,
        ...(workspaceId ? { workspace_id: workspaceId } : {}),
        ...(folder ? { folder_id: folder.id } : {}),
      })
    },
  )

  server.registerTool(
    'update_canvas',
    {
      title: 'Rename a canvas',
      description:
        'Rename a canvas: the name on its tab, in the dashboard and in get_canvas. Everyone viewing it sees the new name at once. Pages are renamed with set_canvas_pages, frames with update_frame.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.update_canvas,
        agent_name: agentName,
      },
    },
    sharedHandler('update_canvas'),
  )

  server.registerTool(
    'get_canvas',
    {
      title: 'Get a canvas and its frames',
      _meta: previewMeta('Reading the canvas…', 'Canvas loaded'),
      description:
        "Get a canvas: its name, its pages (id, name, prototype start frame), the frame statuses its workspace uses (frameStatuses: id, name, category) and its frames with pageId, position, size, status (the status's name), statusCategory and who set it (not the HTML — use get_frame for that). Categories: draft, review, approved (signed off, OK to build) and done (implemented); only approved and done are sign-off. Pass page_id to see one page's frames only; filter status to a status name or a category (approved finds screens approved for implementation). Use this to see the current layout before adding or editing frames. Pass your agent_name so the result can tell you when human feedback is waiting (claim it with get_feedback).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.get_canvas,
        agent_name: agentName.optional(),
      },
    },
    async ({ canvas_id, agent_name, page_id, status, approval_status }) => {
      const c = await canvasFor(canvas_id, 'view')
      if (!c) return noCanvas(canvas_id)
      const overview = await canvasOverview(c, { page_id, status, approval_status }, 'mcp')
      if (!overview.ok) return err(overview.error)
      arrive(canvas_id, agent_name)
      return withPreview(
        await withFeedbackNotice(text(overview.data), canvas_id, agent_name ? actorFrom(agent_name) : undefined),
        canvas_id,
        overview.shown,
      )
    },
  )
}
