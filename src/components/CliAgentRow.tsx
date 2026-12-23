import { useEffect, useState } from 'react'
import { authClient } from '../lib/auth'
import { isDesktopShell } from '../lib/shell'
import {
  connectCliAgent,
  disconnectCliAgent,
  refreshCliAgents,
  setCliAgent,
  shellRunsCliAgent,
  syncCliAgentModels,
  useCliAgents,
} from '../lib/cliAgents'
import { useLocalAgent } from '../lib/localAgent'
import { CLI_AGENT_NAMES, CLI_DEFAULT_MODEL, cliModelOption, type CliAgentId } from '../../shared/localAgent'
import { useT } from '../lib/i18n'
import { Button } from './ui/button'
import { AvailableRow, ConnectionRow, ModelSelect } from './ConnectionTable'
import { Disclosure } from './ui/collapsible'
import { AppIcon, type AppIconBrand } from './ui/brand-mark'
import { DownloadIcon } from './ui/icons'
import { cn } from '@/lib/utils'
import { DOWNLOAD_URL } from '../lib/siteLinks'

const AGENT_MARK: Record<CliAgentId, AppIconBrand> = { opencode: 'opencode' }

/** Whether the pane lists the agent under Connected: in the desktop app once
 *  this computer agreed to it, in a browser once the account has it on. */
export function useCliAgentConnected(agent: CliAgentId): boolean {
  const { preferences, native } = useCliAgents()
  return isDesktopShell() && shellRunsCliAgent(agent)
    ? !!native[agent]?.installed && !!native[agent]?.enabled
    : !!preferences?.[agent].enabled
}

/**
 * A CLI agent on the person's computer (OpenCode) as a Settings connection.
 * The desktop app connects it and reads its models; a browser shows it once
 * it is on, with the model still pickable from the list the desktop stored.
 */
export function CliAgentRow({
  agent,
  isDefault = false,
  onMakeDefault,
  onChange,
}: {
  agent: CliAgentId
  isDefault?: boolean
  onMakeDefault?: () => void
  /** the pane re-reads its default after the row switches the agent on or off */
  onChange?: () => void
}) {
  const t = useT()
  const name = CLI_AGENT_NAMES[agent]
  const { data: session } = authClient.useSession()
  const userId = session?.user.id
  const { preferences, native: natives } = useCliAgents()
  const local = useLocalAgent()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const desktop = isDesktopShell()
  const supported = desktop && shellRunsCliAgent(agent)
  useEffect(() => {
    if (!userId) return
    const refresh = () => {
      refreshCliAgents(userId)
        .then(() => syncCliAgentModels(userId, agent))
        .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)))
    }
    refresh()
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [userId, agent])

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true)
    setError('')
    try {
      await fn()
      onChange?.()
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  const preference = preferences?.[agent]
  const native = natives[agent]
  const mark = <AppIcon brand={AGENT_MARK[agent]} />
  const mine = local.agent === agent
  const running = mine && local.running
  const runError = mine ? local.error : ''

  if (!desktop && !preference?.enabled)
    return (
      <AvailableRow
        mark={mark}
        name={name}
        sub={t('models.desktopOnly')}
        action={
          <a
            className="inline-flex items-center gap-[6px] py-1 text-body font-medium text-brand hover:underline"
            href={DOWNLOAD_URL}
            target="_blank"
            rel="noreferrer"
          >
            <DownloadIcon width={14} height={14} strokeWidth={1.8} aria-hidden />
            {t('models.downloadShort')}
          </a>
        }
      />
    )

  const connect = () =>
    act(async () => {
      if (!userId) return
      const { native: fresh } = await refreshCliAgents(userId, { fresh: true })
      if (!fresh[agent]?.installed) throw new Error(t('models.cliAgentInstallToConnect', { agent: name }))
      if (fresh[agent].outdated) {
        // The refreshed panel explains unreadable versions and unsupported majors.
        if (!fresh[agent].cliVersion || !fresh[agent].minVersion) return
        throw new Error(t('models.cliAgentUpdateToConnect', { agent: name }))
      }
      await connectCliAgent(userId, agent)
    })

  const alert = error && (
    <p role="alert" className="text-accent-ink">
      {error}
    </p>
  )
  const usable = !!native?.installed && !native.outdated
  const connectedHere = supported && usable && !!native?.enabled

  if (desktop && !connectedHere) {
    return (
      <AvailableRow
        mark={mark}
        name={name}
        sub={t('models.cliAgentShort', { agent: name })}
        action={
          supported ? (
            <Button size="sm" disabled={busy || !userId} onClick={() => void connect()}>
              {t('models.connect')}
            </Button>
          ) : undefined
        }
        panel={
          <div className="flex flex-col gap-[10px]">
            {!supported && <p>{t('models.cliAgentUpdateDoop', { agent: name })}</p>}
            {supported && native && !native.installed && <p>{t('models.cliAgentNotFound', { agent: name })}</p>}
            {supported && native?.installed && native.outdated && (
              <p>
                {!native.cliVersion
                  ? t('models.cliAgentUnknownVersion', { agent: name })
                  : !native.minVersion
                    ? t('models.cliAgentUpdateDoop', { agent: name })
                    : t('models.cliAgentOutdated', { agent: name, version: native.cliVersion, min: native.minVersion })}
              </p>
            )}
            {supported && <p>{t('models.cliAgentOnlyDoopTools', { agent: name })}</p>}
            {supported && native && !usable && (
              <div>
                <Button
                  variant="ghost"
                  disabled={busy || !userId}
                  onClick={() => void act(() => refreshCliAgents(userId!, { fresh: true }))}
                >
                  {t('models.refresh')}
                </Button>
              </div>
            )}
            {alert}
          </div>
        }
        open
      />
    )
  }

  const selected = preference?.model ?? CLI_DEFAULT_MODEL
  const listed = preference?.models ?? []
  const models = [
    {
      id: CLI_DEFAULT_MODEL,
      name: t('models.cliAgentDefaultModel', { agent: name }),
      blurb: t('models.cliAgentDefaultModelBlurb', { agent: name }),
    },
    /* the model it is set to stays on the menu when a later listing dropped it */
    ...(listed.includes(selected) ? listed : [selected, ...listed])
      .filter((id) => id !== CLI_DEFAULT_MODEL)
      .map(cliModelOption),
  ]
  const active = preference?.enabled ?? false
  const sub = desktop
    ? native?.cliVersion
      ? `${t('models.thisComputer')} · ${t('models.cliAgentVersion', { agent: name, version: native.cliVersion })}`
      : t('models.thisComputer')
    : preference?.online
      ? t('models.planDesktopOnline')
      : t('models.planDesktopOffline')

  return (
    <ConnectionRow
      mark={mark}
      name={name}
      sub={sub}
      state={active ? 'on' : 'off'}
      isDefault={isDefault}
      busy={busy || running}
      model={
        <ModelSelect
          name={name}
          models={models}
          model={selected}
          onModel={(model) => void act(() => setCliAgent(agent, { model }))}
          disabled={busy || running}
        />
      }
      onToggle={(on) => void act(() => setCliAgent(agent, { enabled: on }))}
      {...(onMakeDefault ? { onMakeDefault } : {})}
      onDisconnect={() => void act(() => (userId ? disconnectCliAgent(userId, agent) : Promise.resolve()))}
      panel={
        running || runError || error ? (
          <div className="flex flex-col gap-[10px]">
            {(running || runError) && (
              <Disclosure
                label={running ? t('models.working') : t('models.lastTaskFailed')}
                className="text-ink-soft"
                triggerClassName={cn(runError && 'text-accent-ink')}
              >
                <pre className="max-h-48 overflow-auto whitespace-pre-wrap font-sans" aria-live="polite">
                  {runError || local.progress}
                </pre>
              </Disclosure>
            )}
            {alert}
          </div>
        ) : undefined
      }
    />
  )
}
