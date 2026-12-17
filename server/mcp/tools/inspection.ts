import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { stampRender } from '../../frameCompose.ts'
import { LayerNotFoundError, screenshotLayer } from '../../layerExport.ts'
import { FRAME_SCREENSHOT_SHAPE, TOOL_SHAPES } from '../../agentToolShapes.ts'
import * as actions from '../../actions.ts'
import { inspectFrame, renderFrame } from '../../screenshot.ts'
import { cacheCapture, primeImage } from '../../previews.ts'
import { renderStamp } from '../../styleVersion.ts'
import { type ToolContext, agentName } from '../context.ts'
import { attachPreview, text, err, croppedNote } from '../responses.ts'
export function registerInspectionTools(
  server: McpServer,
  { actorFrom, frameFor, noFrame, withFeedbackNotice, arrive, previewMeta, embedsCard }: ToolContext,
) {
  server.registerTool(
    'inspect_frame',
    {
      title: 'Inspect a rendered frame',
      description:
        "Render a frame and read it as data rather than pixels: the design in use (colors, backgrounds, fonts, sizes, radii, shadows, CSS variables), an outline of its key elements with text, box (design px) and computed style, and `problems`: content past the frame's edge, text cut off by its box, and text or controls overlapping. Problems are candidates to check against the screenshot: a deliberate overlap (stacked avatars, a label on a photo) or a clipped preview is fine as it is. Pass selectors to report on those elements instead of the automatic outline (a data-doop-id, a class, any CSS selector). Use it with get_frame_screenshot to pin down what looks wrong, and before editing a large frame.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.inspect_frame,
        agent_name: agentName.optional(),
      },
    },
    async ({ frame_id, selectors, agent_name }) => {
      const f = await frameFor(frame_id, 'view')
      if (!f) return noFrame(frame_id)
      arrive(f.canvasId, agent_name)
      try {
        const inspection = await inspectFrame({ ...f }, { selectors })
        return await withFeedbackNotice(
          text({ ...inspection, ...actions.frameStatusView(f) }),
          f.canvasId,
          agent_name ? actorFrom(agent_name) : undefined,
        )
      } catch (e) {
        return err(e instanceof Error ? e.message : 'inspection failed')
      }
    },
  )

  server.registerTool(
    'get_frame_screenshot',
    {
      title: 'Screenshot a frame',
      _meta: previewMeta('Rendering the frame…', 'Frame rendered'),
      description:
        'Review the whole frame as a PNG after each edit. Check spacing, overflow, contrast and alignment. For a closer look, pass element_id or selector to crop to one element.',
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        ...FRAME_SCREENSHOT_SHAPE,
        scale: z
          .literal([1, 2])
          .optional()
          .describe('Device scale factor: 1 (default) or 2 for a retina-resolution image'),
        agent_name: agentName.optional(),
      },
    },
    async ({ frame_id, scale = 1, delay_ms, element_id, selector, agent_name }) => {
      const live = await frameFor(frame_id, 'view')
      if (!live) return noFrame(frame_id)
      arrive(live.canvasId, agent_name)
      /* a snapshot: an edit landing while Chromium renders must not stamp
         this older image with its newer updatedAt, or the cache would serve
         it as current for the next five minutes */
      const f = { ...live }
      const stamp = stampRender(renderStamp(f), f)
      try {
        const layer = screenshotLayer(f, element_id, selector)
        const png = await renderFrame(f, scale, { delayMs: delay_ms, layer })
        if (!layer && delay_ms === undefined) primeImage(f, scale, png, stamp)
        const data = png.toString('base64')
        const timing = delay_ms === undefined ? '' : `, ${delay_ms} ms delay`
        const result = await withFeedbackNotice(
          {
            content: [
              { type: 'image' as const, data, mimeType: 'image/png' },
              {
                type: 'text' as const,
                text: layer
                  ? `Screenshot of element ${element_id || selector} in “${f.name}” @${scale}x${timing}`
                  : `Screenshot of “${f.name}” (${f.width}×${f.height}@${scale}x, html ${f.html.length} bytes${timing})${croppedNote(f, scale)}`,
              },
            ],
          },
          f.canvasId,
          agent_name ? actorFrom(agent_name) : undefined,
        )
        if (layer || !embedsCard) return result
        const response = attachPreview(result, f.canvasId, [f])
        if (delay_ms !== undefined) {
          response.structuredContent.frames[0]!.image_url = cacheCapture(f, png, stamp)
        }
        return response
      } catch (e) {
        if (e instanceof LayerNotFoundError) return err(e.message)
        return err(`screenshot failed: ${e instanceof Error ? e.message : String(e)}`)
      }
    },
  )
}
