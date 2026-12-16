import { wake as wakeUserWork } from '../localAgent.ts'
import express from 'express'
import { reportError } from '../errorReports.ts'
import * as allowance from '../allowance.ts'
import * as modelAccounts from '../modelAccounts.ts'
import { getLocalAgentPreference } from '../localAgentPreferences.ts'
import { getCliAgentPreferences } from '../cliAgentPreferences.ts'
import { isLocalProvider, localAgentKindOf } from '../../shared/localAgent.ts'
import { accountsView, listRunners } from '../agentRunners.ts'
import { setStoredDefault } from '../agentDefaults.ts'
import { isRunnerProvider } from '../../shared/agentRunner.ts'

export function mountAgentSettingsRoutes(app: express.Express) {
  /* free-tier meter for the resident team: {used, limit, connected, byoModel} */
  app.get('/api/agent-allowance', (req, res) => {
    allowance
      .getAllowance(req.user!.id)
      .then((a) => res.json(a))
      .catch((error: unknown) => {
        reportError(error, { where: 'agent_allowance.read', req })
        res.status(500).json({ error: 'allowance unavailable' })
      })
  })

  /* the connections the composer may send a task to, and the Settings default */
  app.get('/api/agent-runners', (req, res) => {
    listRunners(req.user!.id)
      .then((runners) => res.json(runners))
      .catch((error: unknown) => {
        reportError(error, { where: 'agent_runners.list', req })
        res.status(500).json({ error: 'runners unavailable' })
      })
  })

  /* which connection comments, @mentions and automations run on; it has to be
   one that is connected and on right now */
  app.put('/api/agent-runners/default', async (req, res) => {
    const provider: unknown = req.body?.provider
    if (!isRunnerProvider(provider)) return res.status(400).json({ error: 'unknown connection' })
    try {
      const userId = req.user!.id
      const local = localAgentKindOf(provider)
      const account = isLocalProvider(provider) ? null : await modelAccounts.getAccount(userId, provider)
      const usable =
        local === 'claude'
          ? (await getLocalAgentPreference(userId)).enabled
          : local
            ? (await getCliAgentPreferences(userId))[local].enabled
            : account?.enabled && modelAccounts.runsAgent(account)
      if (!usable) return res.status(400).json({ error: 'connect and switch that on first' })
      await setStoredDefault(userId, provider)
      res.json(await accountsView(userId))
      wakeUserWork(userId)
    } catch (error) {
      reportError(error, { where: 'agent_runners.set_default', req })
      res.status(500).json({ error: 'could not change the default' })
    }
  })
}
