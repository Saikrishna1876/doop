import express from 'express'
import { AccessNotSaved } from '../accessReads.ts'
import { WorkBudgetError } from '../workBudget.ts'
import { type OpenTransaction } from '../journal.ts'
import { CanvasMismatchError, FRAME_CHANGED, FrameVersionConflict } from '../canvasWrites.ts'

/** A route whose handler awaits a canvas write (server/canvasWrites.ts). Express 4 hands a
 *  synchronous handler's throw to the error handlers but drops an async one's rejection, so
 *  the rejection is passed on here: `undoRequest` then undoes the request's writes before
 *  anything answers it, as it did when these handlers were synchronous. */
export function writeRoute<Params extends Record<string, string> = { id: string }>(
  handler: (req: express.Request<Params>, res: express.Response) => Promise<unknown>,
): express.RequestHandler<Params> {
  return (req, res, next) => {
    handler(req, res).catch(next)
  }
}

/** The version a request said it edited (`expectedUpdatedAt`, which `requireFrame` has checked
 *  is a nonnegative integer), as the command's `ifUpdatedAt`: the host checks it again as it
 *  writes, which is the check that counts. */
export function versionCheck(expectedUpdatedAt: unknown): { ifUpdatedAt?: number } {
  return typeof expectedUpdatedAt === 'number' ? { ifUpdatedAt: expectedUpdatedAt } : {}
}

/** A canvas write refused for what its caller asserted: the frame moved past the version the
 *  request edited (the same 409 and body `requireFrame` answers), or is on another canvas. */
export const canvasWriteRefusal: express.ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error)
  if (error instanceof FrameVersionConflict) return res.status(409).json({ error: FRAME_CHANGED, frame: error.frame })
  if (error instanceof CanvasMismatchError) return res.status(409).json({ error: error.message })
  next(error)
}

/** Undo what the request has changed so far (nothing once its response has started). */
export function undoRequestWrites(res: express.Response) {
  ;(res.locals.writes as OpenTransaction | undefined)?.rollback()
}

/** A handler threw: what the request had changed is undone before anything answers it. */
export const undoRequest: express.ErrorRequestHandler = (error, _req, res, next) => {
  undoRequestWrites(res)
  next(error)
}

/** An import route's failure, passed on by writeRoute: what the request wrote is undone, a spent
 *  work budget answers 422 as everywhere (passed on), anything else the JSON 400 the import routes
 *  always answered, a refused write included. */
export const importRefusal =
  (fallback: string): express.ErrorRequestHandler =>
  (error, _req, res, next) => {
    if (res.headersSent || error instanceof WorkBudgetError) return next(error)
    undoRequestWrites(res)
    res.status(400).json({ error: error instanceof Error ? error.message : fallback })
  }

/** An access change Postgres did not store (server/accessReads.ts): nothing changed, and the
 *  person is told to try again. */
export const accessNotSaved: express.ErrorRequestHandler = (error, _req, res, next) => {
  if (!(error instanceof AccessNotSaved) || res.headersSent) return next(error)
  res.status(503).json({ error: error.message, code: 'access_not_saved' })
}

/** A request the component engine refused for costing too much: nothing was written. */
export const workBudgetRefusal: express.ErrorRequestHandler = (error, _req, res, next) => {
  if (!(error instanceof WorkBudgetError) || res.headersSent) return next(error)
  res.status(422).json({ error: error.message, code: 'work_budget_exceeded' })
}
