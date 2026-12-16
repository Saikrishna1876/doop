import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { TOOL_SHAPES } from '../../agentToolShapes.ts'
import { runCanvasWrite } from '../../canvasWrites.ts'
import { COMPOSE_CHECK } from '../../guide.ts'
import { frameEditProblem, unbalancedProblem } from '../../componentActions.ts'
import { frameSummary } from '../../canvasOverview.ts'
import { streamChunkNotes } from '../../componentTools.ts'
import { type ToolContext, agentName } from '../context.ts'
import {
  err,
  withNotesFirst,
  textWithNudge,
  REVIEW_NUDGE,
  text,
  withGuidelinesNudge,
  withEscapeNote,
  withComponentNotes,
} from '../responses.ts'
export function registerFrameEditsTools(
  server: McpServer,
  { actorFrom, frameFor, noFrame, withFeedback, withStatusNudge, previewMeta, withPreview }: ToolContext,
) {
  server.registerTool(
    'append_frame_html',
    {
      title: 'Stream HTML into a frame',
      description:
        'Stream a design into a frame section by section — every chunk renders for viewers the moment it arrives, so they watch the design build up live. Prefer this over set_frame_html when creating or reworking a whole design. Send the HTML in document order, ONE complete section per call (head+styles first, then the hero, then each following section), roughly 1–4 KB per chunk. Set start=true on the FIRST chunk (replaces any existing content and shows a live "designing…" badge) and done=true on the LAST chunk. End chunks at element boundaries — partial HTML is healed, but a complete section paints cleanly. When reworking, keep data-doop-* attributes on elements you carry over (comments and links point at data-doop-id). ' +
        COMPOSE_CHECK,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        frame_id: z.string(),
        html_chunk: z
          .string()
          .describe('The next piece of HTML, appended to what has been sent so far. Raw markup — never escaped.'),
        start: z.boolean().optional().describe('true on the first chunk — clears the frame and starts the live stream'),
        done: z.boolean().optional().describe('true on the final chunk — ends the live stream'),
        agent_name: agentName,
      },
    },
    async ({ frame_id, html_chunk, start, done, agent_name }) => {
      const current = await frameFor(frame_id, 'edit')
      if (!current) return noFrame(frame_id)
      /* refused there if the chunk adds inline data, read joined to the end of the stream so
         far, with the wording for a chunk that only completes a block (server/canvasWrites.ts) */
      const appended = await runCanvasWrite(current.canvasId, {
        type: 'append-frame-html',
        frameId: frame_id,
        chunk: html_chunk,
        actor: actorFrom(agent_name),
        ...(start !== undefined ? { start } : {}),
        ...(done !== undefined ? { done } : {}),
        inline: 'mcp',
      })
      if (!appended.ok && 'inline' in appended) return err(appended.inline)
      if (!appended.ok) return noFrame(frame_id)
      const frame = appended.frame
      const result = withNotesFirst(
        done
          ? textWithNudge(
              { ok: true, streaming: false, htmlBytes: frame.html.length },
              `Stream complete. ${REVIEW_NUDGE}`,
            )
          : text({ ok: true, streaming: true, htmlBytes: frame.html.length }),
        streamChunkNotes(frame, { start, done }),
      )
      /* nudge only on the first chunk — mid-stream results should stay lean.
         The escape check rides along: the opening chunk decides the stream. */
      const nudged = start
        ? withGuidelinesNudge(withEscapeNote(result, html_chunk), frame.canvasId, actorFrom(agent_name))
        : result
      return await withStatusNudge(
        await withFeedback(nudged, frame.canvasId, actorFrom(agent_name)),
        frame.canvasId,
        actorFrom(agent_name),
      )
    },
  )

  server.registerTool(
    'edit_frame_html',
    {
      title: 'Edit a frame’s HTML in place',
      _meta: previewMeta('Editing the frame…', 'Frame edited'),
      description:
        'Make a targeted edit to a frame: exact find-and-replace in its HTML, as get_frame returned it (a <doop-use> can be edited like any tag). Use this for small tweaks (copy, a color, spacing, one element) instead of resending the whole document — the change morphs into the rendered frame in place. old_str must appear EXACTLY ONCE in the current HTML (call get_frame first if unsure); include enough surrounding context to make it unique. Keep data-doop-* attributes on the element you edit: comments and links point at its data-doop-id. new_str must open and close as many <doop-use> and <template> tags as old_str does: an edit that leaves one unclosed is refused, so include the closing tags in the same edit or replace the whole instance in one call.',
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.edit_frame_html,
        agent_name: agentName,
      },
    },
    async ({ frame_id, old_str, new_str, agent_name }) => {
      const f = await frameFor(frame_id, 'edit')
      if (!f) return noFrame(frame_id)
      /* matched in whichever form the text was copied from, and checked for inline data the
         frame did not hold, where the frame's writes are run (server/canvasWrites.ts) */
      const edited = await runCanvasWrite(f.canvasId, {
        type: 'edit-frame-html',
        frameId: frame_id,
        find: old_str,
        replace: new_str,
        actor: actorFrom(agent_name),
        inline: 'mcp',
      })
      if (!edited.ok) {
        if ('missing' in edited) return noFrame(frame_id)
        if ('unbalanced' in edited) return err(unbalancedProblem(edited.unbalanced, 'old_str', 'new_str'))
        return err('inline' in edited ? edited.inline : frameEditProblem(edited.problem, 'old_str', 'get_frame'))
      }
      const frame = edited.frame
      return withPreview(
        await withStatusNudge(
          await withFeedback(
            withComponentNotes(textWithNudge({ ok: true, frame: frameSummary(frame) }, REVIEW_NUDGE), frame),
            frame.canvasId,
            actorFrom(agent_name),
          ),
          frame.canvasId,
          actorFrom(agent_name),
        ),
        frame.canvasId,
        [frame],
      )
    },
  )
}
