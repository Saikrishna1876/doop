import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { registerWebhookTools } from './webhooks.ts'
import { registerFolderTools } from './folders.ts'
import { type ToolContext } from '../context.ts'
import { text, err } from '../responses.ts'
export function registerFoldersAndWebhooksTools(
  server: McpServer,
  { canvasFor, noCanvas, arrive, ownerId }: ToolContext,
) {
  registerWebhookTools(server, { ownerId, canvasFor, noCanvas, arrive, text, err })

  registerFolderTools(server, { ownerId, canvasFor, noCanvas, text, err })
}
