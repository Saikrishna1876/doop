import type express from 'express'
import { store } from '../store.ts'
import { beginOperation, endOperation, withinOperation } from '../workBudget.ts'
import { openTransaction } from '../journal.ts'

function canvasOfPath(path: string): string | undefined {
  const [, kind, id] = /^\/api\/(canvases|frames)\/([^/]+)/.exec(path) ?? []
  if (!id) return undefined
  return kind === 'canvases' ? id : store.getFrame(id)?.canvasId
}

/* every request is one operation: the component engine's work budget is counted against
   it, and the stall watchdog can name it while it runs (server/workBudget.ts). It is one
   write boundary too (server/journal.ts): what its handler changed is committed as the
   response starts (so the room hears of a write just before its author is answered, as
   it always did), and undone when the handler threw instead (`undoRequest`). A
   handler still at work when its client goes away commits what it has done by then, and
   whatever it does afterwards commits as it goes. */
export const requestOperation: express.RequestHandler = (req, res, next) => {
  const operation = beginOperation(`${req.method} ${req.path}`, canvasOfPath(req.path))
  const writes = openTransaction()
  res.locals.writes = writes
  const writeHead = res.writeHead.bind(res)
  res.writeHead = ((...args: Parameters<typeof writeHead>) => {
    writes.commit()
    return writeHead(...args)
  }) as typeof res.writeHead
  res.once('close', () => {
    writes.commit()
    /* an event stream is open for as long as its reader is there: not a slow operation */
    operation.quiet = String(res.getHeader('content-type') ?? '').includes('text/event-stream')
    endOperation(operation)
  })
  withinOperation(operation, () => writes.run(next))
}
