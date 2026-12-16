import { ComponentError, LibraryPlanError, LibraryPublisherError } from '../componentActions.ts'
import { wireComponent } from '../../shared/components.ts'
import type { ComponentDef } from '../../shared/components.ts'
import express from 'express'
import { transaction } from '../journal.ts'

const isDefinition = (value: unknown): value is ComponentDef =>
  typeof value === 'object' && value !== null && 'template' in value && 'history' in value

/** A component route's answer as a browser gets it: the definition it hands back, itself or
 *  as `component`, without its earlier revisions (the revisions route lists those). */
function withoutRevisions(result: unknown): unknown {
  if (isDefinition(result)) return wireComponent(result)
  if (typeof result !== 'object' || result === null || !('component' in result)) return result
  return isDefinition(result.component) ? { ...result, component: wireComponent(result.component) } : result
}

/** One component call as one unit: a refusal answered by `componentRefusal` (a 400, a 402, a
 *  403) leaves nothing of the call behind. `run` may await (a write through the canvas write
 *  entry, server/canvasWrites.ts): then this is a promise to await inside `writeRoute`, and
 *  anything but a refusal rejects to the error handlers. A synchronous `run` is answered here and
 *  then, and anything but a refusal is thrown, as it always was. */
export function componentRoute(res: express.Response, run: () => Promise<unknown>): Promise<void>

export function componentRoute(res: express.Response, run: () => unknown): void

export function componentRoute(res: express.Response, run: () => unknown): Promise<void> | void {
  const refused = (error: unknown) => {
    if (!componentRefusal(res, error)) throw error
  }
  try {
    const done = transaction(run)
    if (!(done instanceof Promise)) {
      res.json(withoutRevisions(done))
      return
    }
    return done.then((value) => void res.json(withoutRevisions(value)), refused)
  } catch (error) {
    refused(error)
  }
}

export type ComponentParams = { id: string; componentId: string }

/** A component call's refusal as its answer; false when the error is not one. */
export function componentRefusal(res: express.Response, error: unknown): boolean {
  /* the 402 every client turns into the upgrade prompt: for the workspace
     that needs a plan, or for making one when the canvas is personal */
  if (error instanceof LibraryPlanError) {
    res.status(402).json({
      error: error.workspaceId ? 'workspace_plan_required' : 'library_needs_workspace',
      ...(error.workspaceId ? { workspaceId: error.workspaceId } : {}),
      message: error.message,
    })
    return true
  }
  if (error instanceof LibraryPublisherError) {
    res.status(403).json({ error: error.message, code: 'library_publish_restricted' })
    return true
  }
  if (error instanceof ComponentError) {
    res.status(400).json({ error: error.message })
    return true
  }
  return false
}
