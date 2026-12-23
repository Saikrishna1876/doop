import type { ReactNode } from 'react'
import { Button } from '../components/ui/button'
import { StatusLabel } from '../components/ui/status-label'
import { useT } from '../lib/i18n'

/** One provider's card: identity row, at most two lines of status in the
 *  middle, and a footer of note + actions. Every card is the same size, so a
 *  provider's setup (a token, a project) goes in a modal, never in the card. */
export function IntegrationCard({
  tile,
  name,
  detail,
  connected,
  footnote,
  actions,
  children,
}: {
  tile: ReactNode
  name: string
  detail: string
  /** null: nothing to connect, so no status line */
  connected: boolean | null
  footnote: string
  actions: ReactNode
  children?: ReactNode
}) {
  const t = useT()
  return (
    <div className="flex h-[180px] flex-col gap-3 rounded-panel border border-line bg-surface px-[18px] pb-4 pt-[18px] shadow-card">
      <div className="flex items-center gap-[11px]">
        {tile}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="text-copy font-medium">{name}</span>
            {connected !== null && (
              <StatusLabel tone={connected ? 'done' : 'muted'}>
                {connected ? t('automations.connected') : t('automations.notConnected')}
              </StatusLabel>
            )}
          </div>
          <div className="mt-0.5 truncate text-label text-ink-soft" title={detail}>
            {detail}
          </div>
        </div>
      </div>
      {children && <div className="line-clamp-2 min-h-0 text-label">{children}</div>}
      <div className="mt-auto flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-label text-ink-faint" title={footnote}>
          {footnote}
        </span>
        {actions}
      </div>
    </div>
  )
}

export function DisconnectButton({ disabled, onClick }: { disabled: boolean; onClick: () => void }) {
  const t = useT()
  return (
    <Button variant="bare" size="sm" className="text-ink-soft" disabled={disabled} onClick={onClick}>
      {t('automations.disconnect')}
    </Button>
  )
}
