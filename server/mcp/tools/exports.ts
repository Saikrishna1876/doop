import { env } from '../../env.ts'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { z } from 'zod'
import { TOOL_SHAPES } from '../../agentToolShapes.ts'
import { MAX_PDF_FRAMES } from '../../pdfExport.ts'
import { layerExport } from '../../layerExport.ts'
import {
  DEFAULT_EXPORT_SCALE,
  MAX_EXPORT_SCALE,
  MIN_EXPORT_SCALE,
  exportPixelSize,
  fitExportScale,
  fullFrameRenderScale,
  parseExportScale,
} from '../../../shared/exportScale.ts'
import { type ToolContext } from '../context.ts'
import { text, err } from '../responses.ts'
export function registerExportsTools(server: McpServer, { frameFor, noFrame, exportPdf }: ToolContext) {
  server.registerTool(
    'export_frame',
    {
      title: 'Export frame as image or PDF',
      description:
        "Export the frame's CURRENT design. PNG/JPG return public URLs for publishing it elsewhere (CMS media library, social post, og:image; the URL re-renders when the frame changes) at `scale` (default 2x; 1, 3 or 4 for other sizes). PDF returns the file itself (an embedded application/pdf resource): vector, text selectable, one page per frame sized to the frame; pass frame_ids to put several frames of the same canvas into one multi-page PDF (pages in the order given: frame_id first, then frame_ids as listed).",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        frame_id: z.string(),
        format: z.enum(['png', 'jpg', 'pdf']).optional().describe('default png'),
        quality: z.number().min(1).max(100).optional().describe('jpg only, default 90'),
        scale: z
          .number()
          .min(MIN_EXPORT_SCALE)
          .max(MAX_EXPORT_SCALE)
          .optional()
          .describe(
            `png/jpg only: pixel density, default ${DEFAULT_EXPORT_SCALE} (a 1080x1350 frame at 2 is 2160x2700). Above 2 a very large frame comes down to fit the render limit; the returned width and height are what you get.`,
          ),
        frame_ids: z
          .array(z.string())
          .max(MAX_PDF_FRAMES)
          .optional()
          .describe(
            `pdf only: more frames from the same canvas to include as extra pages, in this order after frame_id (up to ${MAX_PDF_FRAMES} in all)`,
          ),
      },
    },
    async ({ frame_id, format, quality, scale, frame_ids }) => {
      const f = await frameFor(frame_id, 'view')
      if (!f) return noFrame(frame_id)
      if (format === 'pdf') return exportPdf(f, frame_ids ?? [])
      const ext = format === 'jpg' ? 'jpg' : 'png'
      const q = ext === 'jpg' ? `&quality=${quality ?? 90}` : ''
      const requested = fitExportScale(f, parseExportScale(scale ?? DEFAULT_EXPORT_SCALE) ?? DEFAULT_EXPORT_SCALE)
      const density = fullFrameRenderScale(f, requested)
      const pixels = exportPixelSize({ width: Math.round(f.width), height: Math.round(f.height) }, density)
      return text({
        image_url: `${env.BETTER_AUTH_URL}/i/${frame_id}.${ext}?scale=${requested}${q}`,
        download_url: `${env.BETTER_AUTH_URL}/i/${frame_id}.${ext}?scale=${requested}${q}&download`,
        scale: density,
        width: pixels.width,
        height: pixels.height,
        note: 'Public URL, no auth needed. To publish: fetch the URL and upload the bytes to the target platform (e.g. WordPress POST /wp/v2/media), or hotlink it directly — it always shows the current design.',
      })
    },
  )

  server.registerTool(
    'export_layer',
    {
      title: 'Export one layer of a frame as an image',
      description:
        "Export ONE element (layer) of a frame as a PNG or JPG: the frame's CURRENT design rendered whole, then cut to that element's box, so inherited styles and whatever paints behind it are in the picture (as Figma exports a layer). Returns public URLs that re-render when the frame changes. Name the element by element_id (its data-doop-id attribute, as get_frame shows it) or, when it has none, by selector (any CSS selector; the first match is used). For the whole frame use export_frame.",
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
      inputSchema: {
        ...TOOL_SHAPES.export_layer,
      },
    },
    async ({ frame_id, element_id, selector, format, quality, scale }) => {
      const f = await frameFor(frame_id, 'view')
      if (!f) return noFrame(frame_id)
      if (!element_id === !selector) return err('pass exactly one of element_id or selector')
      const result = layerExport(f, element_id ? { elementId: element_id } : { selector: selector! }, {
        format,
        quality,
        scale,
      })
      if (!result.ok) return err(result.error)
      const { ok: _ok, ...urls } = result
      return text(urls)
    },
  )
}
