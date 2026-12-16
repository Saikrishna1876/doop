import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { store } from '../../store.ts'
import { TOOL_SHAPES } from '../../agentToolShapes.ts'
import { runCanvasWrite } from '../../canvasWrites.ts'
import { updateFrameMetaWithFit } from '../../frameFit.ts'
import { canApproveCanvas } from '../../access.ts'
import { captureFeature } from '../../featureEvents.ts'
import * as persist from '../../db/persist.ts'
import { frameSummary } from '../../canvasOverview.ts'
import { type ToolContext, agentName } from '../context.ts'
import { err, withFitNote, text, textWithNudge, REVIEW_NUDGE } from '../responses.ts'
export function registerFrameLifecycleTools(
  server: McpServer,
  { actorFrom, frameFor, noFrame, withFeedback, arrive, previewMeta, withPreview, ownerId, owner }: ToolContext,
) {
  server.registerTool(
    'update_frame',
    {
      title: 'Rename, move or resize a frame',
      _meta: previewMeta('Updating the frame…', 'Frame updated'),
      description:
        "Update frame metadata in one call: rename it (name), move it on its page (x, y), resize it (width, height, or fit_to_content to size it to its content), turn it (rotation: degrees clockwise about its centre; 0 straightens it), or move it to another page (pageId from get_canvas; it keeps its x/y unless you pass new ones and lands in front of that page's frames). Set locked to true to lock the frame on the canvas (humans cannot select, move, resize or delete it from the stage until it is unlocked) or false to unlock it.",
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.update_frame,
        agent_name: agentName,
      },
    },
    async ({ frame_id, agent_name, fit_to_content, ...patch }) => {
      const found = await frameFor(frame_id, 'edit')
      const canvas = found && store.getCanvas(found.canvasId)
      if (!canvas) return noFrame(frame_id)
      const updated = await updateFrameMetaWithFit(canvas, frame_id, patch, fit_to_content, actorFrom(agent_name))
      if (!updated.ok) return err(updated.error)
      const { frame } = updated.value
      const result = withFitNote(text({ ok: true, frame: frameSummary(frame) }), updated.value)
      return withPreview(await withFeedback(result, frame.canvasId, actorFrom(agent_name)), frame.canvasId, [frame])
    },
  )

  server.registerTool(
    'set_frame_approval',
    {
      title: 'Set a frame’s status',
      description:
        'Set a frame\'s status for the person you work for: one of the canvas\'s frameStatuses (get_canvas), named by its name (e.g. "Ready for review", "Approved", "Implemented") or category (draft, review, approved, done; "ready_for_dev" reads as approved). Entering an approved or done status signs off the current design for implementation. Only when a human asks you to: never sign off or move your own designs on your own initiative, and never to get past a review. The status is recorded as theirs, set through you (approval.approvedBy is the person, approval.approvedVia your agent_name), and it starts any status automations on the canvas just as a human change does. Editing the HTML or size of a signed-off frame afterwards moves it to the first review status.',
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.set_frame_approval,
        agent_name: agentName,
      },
    },
    async ({ frame_id, status, agent_name }) => {
      if (!ownerId || !owner) return err('this connection is not signed in to a Doop account')
      const found = await frameFor(frame_id, 'edit')
      if (!found) return noFrame(frame_id)
      const approving = store.getCanvas(found.canvasId)
      if (!approving || !(await canApproveCanvas(ownerId, approving)))
        return err(
          'only approvers may approve frames in this folder, and this account is not one: ask an approver to sign it off',
        )
      const actor = actorFrom(agent_name)
      arrive(found.canvasId, agent_name)
      const result = await runCanvasWrite(found.canvasId, {
        type: 'agent-approval',
        frameId: frame_id,
        status,
        user: { id: ownerId, name: owner },
        actor,
      })
      if (!result.ok) return err(result.error)
      return await withFeedback(
        text({ ok: true, status: result.status.name, frame: frameSummary(result.frame) }),
        result.frame.canvasId,
        actor,
      )
    },
  )

  server.registerTool(
    'list_frame_versions',
    {
      title: 'List a frame’s version history',
      description:
        'List the earlier states of a frame, newest first: every design a replace, stream or restore overwrote, with who authored it and when. HTML is not included — restore_frame_version brings a state back, get_frame shows the current one.',
      inputSchema: { frame_id: z.string(), agent_name: agentName.optional() },
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async ({ frame_id, agent_name }) => {
      const f = await frameFor(frame_id, 'view')
      if (!f) return noFrame(frame_id)
      arrive(f.canvasId, agent_name)
      const versions = await persist.listFrameVersions(frame_id)
      return text({
        frame: frameSummary(f),
        versions: versions.map((v) => ({
          id: v.id,
          savedBy: v.savedBy,
          savedByKind: v.savedByKind,
          savedAt: new Date(v.savedAt).toISOString(),
          width: v.width,
          height: v.height,
          htmlBytes: v.htmlBytes,
        })),
      })
    },
  )

  server.registerTool(
    'restore_frame_version',
    {
      title: 'Restore an earlier version of a frame',
      description:
        'Put a frame back to one of its earlier states (from list_frame_versions): its HTML and size are restored, name and position stay. The design being replaced is filed as a version first, so a restore can itself be undone. Use it when a human asks for the previous version, or when your own rework turned out worse than what was there.',
      inputSchema: { frame_id: z.string(), version_id: z.string(), agent_name: agentName },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async ({ frame_id, version_id, agent_name }) => {
      const current = await frameFor(frame_id, 'edit')
      if (!current) return noFrame(frame_id)
      const restored = await runCanvasWrite(current.canvasId, {
        type: 'restore-version',
        frameId: frame_id,
        versionId: version_id,
        actor: actorFrom(agent_name),
      })
      if (restored === null) return err(`no version ${version_id} on frame ${frame_id} — call list_frame_versions`)
      if (!restored) return noFrame(frame_id)
      captureFeature(ownerId, 'frame_version_restored', 'mcp', { canvas_id: restored.frame.canvasId })
      return await withFeedback(
        textWithNudge({ ok: true, frame: frameSummary(restored.frame) }, REVIEW_NUDGE),
        restored.frame.canvasId,
        actorFrom(agent_name),
      )
    },
  )

  server.registerTool(
    'delete_frame',
    {
      title: 'Delete a frame',
      description: 'Delete a frame from its canvas.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: { frame_id: z.string(), agent_name: agentName },
    },
    async ({ frame_id, agent_name }) => {
      const current = await frameFor(frame_id, 'edit')
      if (!current) return noFrame(frame_id)
      const frame = await runCanvasWrite(current.canvasId, {
        type: 'delete-frame',
        frameId: frame_id,
        actor: actorFrom(agent_name),
      })
      if (!frame) return noFrame(frame_id)
      return text({ ok: true, deleted: frame.name })
    },
  )
}
