import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { store } from '../../store.ts'
import { composedHtml } from '../../frameCompose.ts'
import { TOOL_SHAPES } from '../../agentToolShapes.ts'
import { runCanvasWrite } from '../../canvasWrites.ts'
import { FIT_NEEDS_HTML, fitWrittenFrame } from '../../frameFit.ts'
import { imagesForFrames } from '../../assets.ts'
import { COMPOSE_CHECK } from '../../guide.ts'
import { compactFrameHtml, instancesIn } from '../../componentActions.ts'
import { frameSummary } from '../../canvasOverview.ts'
import { componentSystemPlan } from '../../reuseNotes.ts'
import { DOOP_ATTR } from '../../../shared/doopAttrs.ts'
import { type ToolContext, agentName } from '../context.ts'
import {
  err,
  withFitNote,
  withComponentNotes,
  withEscapeNote,
  textWithNudge,
  REVIEW_NUDGE,
  text,
  withGuidelinesNudge,
} from '../responses.ts'
export function registerFramesTools(
  server: McpServer,
  {
    actorFrom,
    canvasFor,
    frameFor,
    noCanvas,
    noFrame,
    withFeedback,
    withFeedbackNotice,
    withStatusNudge,
    arrive,
    previewMeta,
    withPreview,
  }: ToolContext,
) {
  server.registerTool(
    'create_frame',
    {
      title: 'Create a frame',
      /* no preview card: in the streaming flow the frame is empty here, and
         a card that shows a blank artboard never updates (append_frame_html
         has no card either). The review screenshot after the stream is the
         first card the person sees. */
      description:
        'Create a new frame on a canvas with an HTML design. A frame is a rectangular artboard that renders a full HTML document (no external network access needed). Put the styles of an element in its style attribute; a <style> block is for what an attribute cannot say (keyframes, states, pseudo-elements, media queries, the reset), and <script> is allowed. If x/y are omitted the frame is auto-placed to the right of existing frames. Everyone viewing the canvas sees it appear live. Use <doop-use> for anything get_canvas lists under components. ' +
        COMPOSE_CHECK,
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
      inputSchema: {
        canvas_id: z.string(),
        ...TOOL_SHAPES.create_frame,
        agent_name: agentName,
      },
    },
    async ({ canvas_id, pageId, name, html, x, y, width, height, fit_to_content, agent_name }) => {
      if (!(await canvasFor(canvas_id, 'edit'))) return noCanvas(canvas_id)
      if (fit_to_content && !html.trim()) return err(FIT_NEEDS_HTML)
      const created = await runCanvasWrite(canvas_id, {
        type: 'create-frame',
        input: { name, pageId, html, x, y, width, height },
        actor: actorFrom(agent_name),
        inline: 'mcp',
      })
      if (created && 'inline' in created) return err(created.inline)
      if (!created) return noCanvas(canvas_id)
      const fit = fit_to_content ? await fitWrittenFrame(created, fit_to_content, actorFrom(agent_name)) : undefined
      const frame = fit?.frame ?? created
      const canvas = store.getCanvas(canvas_id)
      const result = withFitNote(
        withComponentNotes(
          withEscapeNote(
            frame.html.length > 0
              ? textWithNudge({ ok: true, frame: frameSummary(frame) }, REVIEW_NUDGE)
              : canvas
                ? textWithNudge({ ok: true, frame: frameSummary(frame) }, componentSystemPlan(canvas))
                : text({ ok: true, frame: frameSummary(frame) }),
            html,
          ),
          frame,
          { review: frame.html.length > 0 },
        ),
        fit,
      )
      return withGuidelinesNudge(
        await withStatusNudge(
          await withFeedback(result, canvas_id, actorFrom(agent_name)),
          canvas_id,
          actorFrom(agent_name),
        ),
        canvas_id,
        actorFrom(agent_name),
      )
    },
  )

  server.registerTool(
    'get_frame',
    {
      title: 'Get a frame and its HTML',
      description:
        'Get a frame including its HTML. Component instances come back as <doop-use> (see the Components section of the guide), and `instances` lists each with its id, props and overridden parts. Write them back the same way.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        frame_id: z.string(),
        expand_components: z
          .boolean()
          .optional()
          .describe('true = every instance written out in full, for when you must read what is rendered'),
        agent_name: agentName.optional(),
      },
    },
    async ({ frame_id, expand_components, agent_name }) => {
      const f = await frameFor(frame_id, 'view')
      if (!f) return noFrame(frame_id)
      arrive(f.canvasId, agent_name)
      const images = (await imagesForFrames([f.id])).get(f.id)
      const instances = f.html.includes(DOOP_ATTR.instance) ? instancesIn(f) : []
      return await withFeedbackNotice(
        text({
          ...frameSummary(f, images),
          /* the full form is the document as rendered: the canvas's component stylesheets
             and token values composed in (server/frameCompose.ts) */
          html: expand_components ? composedHtml(f.canvasId, f.html) : compactFrameHtml(f),
          ...(instances.length ? { instances } : {}),
        }),
        f.canvasId,
        agent_name ? actorFrom(agent_name) : undefined,
      )
    },
  )

  server.registerTool(
    'set_frame_html',
    {
      title: 'Replace a frame’s HTML',
      _meta: previewMeta('Redesigning the frame…', 'Frame redesigned'),
      description:
        'Replace the HTML design of a frame in one shot. The change renders live for everyone viewing the canvas. For new or heavily reworked designs, prefer append_frame_html so viewers can watch the design stream in. Keep data-doop-* attributes on elements you carry over: comments and links point at data-doop-id, prototype wiring and locks ride on the others. ' +
        COMPOSE_CHECK,
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.set_frame_html,
        agent_name: agentName,
      },
    },
    async ({ frame_id, html, fit_to_content, agent_name }) => {
      const current = await frameFor(frame_id, 'edit')
      if (!current) return noFrame(frame_id)
      /* refused there if it adds inline data: every form the agent may have read the frame in
         counts as what it already held, so a rewrite of the full form carries over what the
         canvas supplies to it (server/canvasWrites.ts) */
      const written = await runCanvasWrite(current.canvasId, {
        type: 'write-frame',
        frameId: frame_id,
        patch: { html },
        actor: actorFrom(agent_name),
        replace: true,
        inline: 'mcp',
      })
      if (written && 'inline' in written) return err(written.inline)
      if (!written) return noFrame(frame_id)
      const fit = fit_to_content ? await fitWrittenFrame(written, fit_to_content, actorFrom(agent_name)) : undefined
      const frame = fit?.frame ?? written
      return withPreview(
        withGuidelinesNudge(
          await withStatusNudge(
            await withFeedback(
              withFitNote(
                withComponentNotes(
                  withEscapeNote(textWithNudge({ ok: true, frame: frameSummary(frame) }, REVIEW_NUDGE), html),
                  frame,
                  { review: true },
                ),
                fit,
              ),
              frame.canvasId,
              actorFrom(agent_name),
            ),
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
