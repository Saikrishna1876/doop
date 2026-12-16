import packageJson from '../package.json' with { type: 'json' }
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Request, Response } from 'express'
import { registerFramePreview } from './chatgptApp.ts'
import { loadToolTargets } from './toolLoads.ts'
import { INSTRUCTIONS } from './mcp/instructions.ts'
import { createToolContext } from './mcp/context.ts'
import { registerDiscoveryTools } from './mcp/tools/discovery.ts'
import { registerCanvasesTools } from './mcp/tools/canvases.ts'
import { registerDesignSystemTools } from './mcp/tools/designSystem.ts'
import { registerCollaborationTools } from './mcp/tools/collaboration.ts'
import { registerRepoCardsTools } from './mcp/tools/repoCards.ts'
import { registerReportingTools } from './mcp/tools/reporting.ts'
import { registerFoldersAndWebhooksTools } from './mcp/tools/foldersAndWebhooks.ts'
import { registerPagesTools } from './mcp/tools/pages.ts'
import { registerFramesTools } from './mcp/tools/frames.ts'
import { registerExportsTools } from './mcp/tools/exports.ts'
import { registerAssetsTools } from './mcp/tools/assets.ts'
import { registerImagesTools } from './mcp/tools/images.ts'
import { registerImportsTools } from './mcp/tools/imports.ts'
import { registerExtensionsTools } from './mcp/tools/extensions.ts'
import { registerComponentsTools } from './mcp/tools/components.ts'
import { registerInspectionTools } from './mcp/tools/inspection.ts'
import { registerFrameEditsTools } from './mcp/tools/frameEdits.ts'
import { registerFrameLifecycleTools } from './mcp/tools/frameLifecycle.ts'
import { serveMcpRequest } from './mcp/http.ts'

/** owner is the connecting user's display name (for attribution); ownerId is
 *  their user id — canvases the agent creates or lists are scoped to it, the
 *  same isolation the web UI gets. clientName names the connecting client
 *  (handleMcpRequest builds one server per stateless request, so it is the
 *  name remembered from initialize, else the OAuth application's): feedback
 *  records it and agent presence reads its brand from it. */
export function buildMcpServer(owner?: string, ownerId?: string, clientName?: string): McpServer {
  const server = new McpServer({ name: 'doop-canvas', version: packageJson.version }, { instructions: INSTRUCTIONS })

  loadToolTargets(server)

  registerFramePreview(server)

  const ctx = createToolContext(owner, ownerId, clientName)

  registerDiscoveryTools(server, ctx)

  registerCanvasesTools(server, ctx)

  registerDesignSystemTools(server, ctx)

  registerCollaborationTools(server, ctx)

  registerRepoCardsTools(server, ctx)

  registerReportingTools(server, ctx)

  registerFoldersAndWebhooksTools(server, ctx)

  registerPagesTools(server, ctx)

  registerFramesTools(server, ctx)

  registerExportsTools(server, ctx)

  registerAssetsTools(server, ctx)

  registerImagesTools(server, ctx)

  registerImportsTools(server, ctx)

  registerExtensionsTools(server, ctx)

  registerComponentsTools(server, ctx)

  registerInspectionTools(server, ctx)

  registerFrameEditsTools(server, ctx)

  registerFrameLifecycleTools(server, ctx)

  return server
}

export function handleMcpRequest(req: Request, res: Response) {
  return serveMcpRequest(req, res, buildMcpServer)
}
export { INSTRUCTIONS } from './mcp/instructions.ts'
export { describeFeedback } from './mcp/feedback.ts'
export { mcpAgentKey } from './mcp/context.ts'
