import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { extensions, type McpToolHelpers } from '../../extensions.ts'
import { frameSummary } from '../../canvasOverview.ts'
import { type ToolContext, agentName } from '../context.ts'
import { err, text, textWithNudge } from '../responses.ts'
import { imports } from '../rateLimits.ts'
export function registerExtensionsTools(
  server: McpServer,
  { actorFrom, canvasFor, noCanvas, withFeedback, withStatusNudge, ownerId }: ToolContext,
) {
  /* extension tools get the same
     per-session helpers the built-in tools close over */
  const extensionHelpers: McpToolHelpers = {
    ownerId,
    agentName,
    actorFrom,
    canvasFor,
    noCanvas,
    err,
    text,
    textWithNudge,
    withFeedback,
    withStatusNudge,
    frameSummary,
    takeImportSlot: (key) => imports.take(key),
  }

  for (const extension of extensions) extension.registerMcpTools?.(server, extensionHelpers)
}
