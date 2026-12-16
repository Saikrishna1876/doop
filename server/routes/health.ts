import express from 'express'
import { store } from '../store.ts'
import * as actions from '../actions.ts'
import * as persist from '../db/persist.ts'

export function mountHealthRoutes(app: express.Express) {
  app.get('/healthz', (_req, res) => res.json({ ok: true }))

  /* how many canvases have their frame HTML in memory (store.load / evictIdle), and the database
   writes that failed since boot, by table (persist.writeFailureCounts) */
  app.get('/healthz/store', (_req, res) => {
    res.json({
      ...store.stats(),
      /* canvases with their comments in memory (actions.comments), and with their tasks */
      comments: actions.commentsInMemory(),
      tasks: actions.tasksInMemory(),
      writeFailures: persist.writeFailureCounts(),
    })
  })
}
