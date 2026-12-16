import { create } from 'zustand'
import { api, ApiError } from './api'
import { useStore } from './store'
import type { LocalAgentJob, LocalAgentKind, LocalAgentPreference, LocalAgentResult } from '../../shared/localAgent'
import { readyCliAgents, refreshCliAgents, resetCliAgents, runCliAgentJob, stopCliAgentJob } from './cliAgents'

export type NativeStatus = {
  installed: boolean
  connected: boolean
  enabled: boolean
  email?: string
  plan?: string
  /** how Claude Code signs in, as `claude auth status` words it: `claude.ai`, `api_key`, `api_key_helper`,
   *  `oauth_token` or `third_party` */
  authMethod?: string
  /** `firstParty`, or the cloud provider a `third_party` login goes through (`bedrock`, `vertex`, `foundry`) */
  apiProvider?: string
  /** the login reaches the model through a gateway (an `ANTHROPIC_BASE_URL`) */
  gateway?: boolean
  /** the "Claude subscription only" switch: API keys and providers are kept out of every run */
  subscriptionOnly?: boolean
  /** the Claude Code found is too old to report or complete a sign-in */
  outdated?: boolean
  cliPath?: string
  cliVersion?: string
  minVersion?: string
  /** chosen in Settings, what the login shell runs, or the newest install found */
  cliSource?: 'chosen' | 'shell' | 'found'
  /** a Claude Code chosen in Settings whose file is gone; the default runs meanwhile */
  chosenMissing?: string
}
type Bridge = {
  __DOOP_CLAUDE_CLI__?: boolean
  __DOOP_CLAUDE_INSTALL__?: boolean
  __DOOP_CLAUDE_CHOOSE__?: boolean
  __DOOP_CLAUDE_LOGIN__?: boolean
  __TAURI__?: {
    core: { invoke: <T>(command: string, args?: Record<string, unknown>) => Promise<T> }
    event: { listen: <T>(name: string, callback: (event: { payload: T }) => void) => Promise<() => void> }
  }
}
const bridge = globalThis as Bridge
export const canInstallClaude = () => bridge.__DOOP_CLAUDE_INSTALL__ === true
export const hasLocalClaude = () => bridge.__DOOP_CLAUDE_CLI__ === true
export const canChooseClaude = () => bridge.__DOOP_CLAUDE_CHOOSE__ === true
/** the shell has the "Claude subscription only" switch; older ones only ever ran on a subscription */
export const canChooseLogin = () => bridge.__DOOP_CLAUDE_LOGIN__ === true

export function invokeClaude<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!hasLocalClaude() || !bridge.__TAURI__)
    return Promise.reject(new Error('Update the Doop desktop app to use local Claude.'))
  return bridge.__TAURI__.core.invoke<T>(command, args)
}

export const useLocalAgent = create<{
  preference: LocalAgentPreference | null
  native: NativeStatus | null
  running: boolean
  /** what the task under way, or the last one, ran on; null before any */
  agent: LocalAgentKind | null
  progress: string
  error: string
}>(() => ({ preference: null, native: null, running: false, agent: null, progress: '', error: '' }))

/** `fresh` asks the login shell again for the `claude` it runs (the Refresh button). */
export async function refreshLocalAgent(userId: string, fresh = false) {
  const [preference, native] = await Promise.all([
    api.localAgent(),
    hasLocalClaude() ? invokeClaude<NativeStatus>('claude_status', { userId, fresh }) : Promise.resolve(null),
  ])
  useLocalAgent.setState({ preference, native })
  return { preference, native }
}

export async function selectLocalAgent(userId: string, preference: LocalAgentPreference) {
  if (preference.enabled) {
    await invokeClaude('claude_connect', { userId, enabled: true })
  }
  const saved = await api.setLocalAgent(preference)
  // Server routing is authoritative. Disabling local execution must not depend
  // on the installed CLI responding to a separate status request.
  useLocalAgent.setState({ preference: saved })
  if (preference.enabled) await refreshLocalAgent(userId)
  useStore.getState().allowanceChanged()
}

/** Flips the "Claude subscription only" switch on this computer, then reads which login now applies. */
export async function setSubscriptionOnly(userId: string, enabled: boolean) {
  await invokeClaude('claude_subscription_only', { enabled })
  await refreshLocalAgent(userId)
}

export async function disconnectLocalAgent(userId: string) {
  const current = useLocalAgent.getState().preference
  await api.setLocalAgent({ enabled: false, model: current?.model ?? 'default', effort: current?.effort })
  await invokeClaude('claude_stop')
  await invokeClaude('claude_connect', { userId, enabled: false })
  await refreshLocalAgent(userId)
  useStore.getState().allowanceChanged()
}

/** Lives above navigation. One random claimant per webview lifetime prevents
 * another device (or a reloaded page) from taking over a still-running process. */
export function startLocalAgent(userId: string): () => void {
  if (!hasLocalClaude()) return () => {}
  const deviceId = crypto.randomUUID()
  let disposed = false
  let polling = false
  let activeId: string | null = null
  let completed: { id: string; result: LocalAgentResult } | null = null
  const unlisten: (() => void)[] = []
  useLocalAgent.setState({ preference: null, native: null, running: false, agent: null, progress: '', error: '' })
  resetCliAgents()
  /* Claude Code and the CLI agents report progress on events of their own */
  for (const event of ['claude-progress', 'cli-agent-progress'])
    bridge
      .__TAURI__!.event.listen<{ id: string; text: string }>(event, ({ payload }) => {
        if (!disposed && payload.id === activeId)
          useLocalAgent.setState((s) => ({ progress: (s.progress + payload.text).slice(-6000) }))
      })
      .then((stop) => {
        if (disposed) stop()
        else unlisten.push(stop)
      })
      .catch(() => {})
  const stopRuns = () => Promise.all([invokeClaude('claude_stop'), stopCliAgentJob()])

  const launch = async (job: LocalAgentJob) => {
    activeId = job.id
    const agent = job.agent ?? 'claude'
    useLocalAgent.setState({ running: true, agent, progress: '', error: '' })
    let result: LocalAgentResult
    try {
      result =
        agent === 'claude'
          ? await invokeClaude<LocalAgentResult>('claude_run', { userId, job })
          : await runCliAgentJob<LocalAgentResult>(userId, job)
    } catch (error) {
      result = { success: false, text: String(error) }
    }
    if (disposed) return
    result.text = result.text.slice(0, 100_000)
    completed = { id: job.id, result }
    useLocalAgent.setState({ running: false, progress: result.text, error: result.success ? '' : result.text })
  }

  const poll = async () => {
    if (disposed || polling) return
    polling = true
    try {
      const native = useLocalAgent.getState().native
      if (!native) {
        await Promise.all([refreshLocalAgent(userId), refreshCliAgents(userId)])
        return
      }
      /* what this computer can run now: Claude Code, and each CLI agent connected here */
      const agents: LocalAgentKind[] = [
        ...(native.enabled && native.connected ? (['claude'] as const) : []),
        ...readyCliAgents(),
      ]
      if (agents.length === 0) return
      if (completed) {
        try {
          await api.finishLocalAgent(completed.id, deviceId, completed.result)
        } catch (error) {
          if (!(error instanceof ApiError && error.status === 409)) throw error
        }
        completed = null
        activeId = null
      }
      const { job, enabled } = await api.pollLocalAgent(deviceId, agents)
      if (disposed) return
      if ((!enabled || !job || job.id !== activeId) && activeId) {
        await stopRuns()
        return
      }
      if (job && !activeId) void launch(job)
    } catch (error) {
      if (!disposed) useLocalAgent.setState({ error: error instanceof Error ? error.message : String(error) })
    } finally {
      polling = false
    }
  }
  void poll()
  const timer = window.setInterval(() => {
    void poll()
  }, 3000)
  return () => {
    disposed = true
    window.clearInterval(timer)
    for (const stop of unlisten) stop()
    // Revocation on the server follows lease expiry; never send the old user's
    // result using a newly signed-in browser session.
    stopRuns().catch(() => {})
  }
}
