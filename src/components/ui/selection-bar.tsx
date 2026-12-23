import * as React from 'react'

import { cn } from '@/lib/utils'
import { useT } from '@/lib/i18n'
import { Button } from './button'

export interface SelectionBarProps extends Omit<React.ComponentProps<'div'>, 'children'> {
  count: number
  total: number
  /** the most the list takes at once: past it the count turns red and says so */
  limit?: number
  /** a range or batch stopped at `limit` rather than go past it (`useChecklist`) */
  capped?: boolean
  /** the bar's text actions, usually `SelectionBarAction`s (Select all, Clear) */
  actions?: React.ReactNode
}

/** The "N of M selected" line over a checklist, with its Select all / Clear
 *  actions on the right. The import reviews and the export checklist share it. */
function SelectionBar({ count, total, limit, capped, actions, className, ...props }: SelectionBarProps) {
  const t = useT()
  const over = limit !== undefined && count > limit
  return (
    <div
      data-slot="selection-bar"
      className={cn('flex items-center justify-between gap-3 px-0.5 pb-[9px]', className)}
      {...props}
    >
      <span className={cn('text-label font-medium', over ? 'text-accent-ink' : 'text-ink-soft')}>
        {t('ui.selectedOf', { count, total })}
        {limit !== undefined && over && t('ui.selectionOverLimit', { count: limit })}
        {limit !== undefined && !over && capped && t('ui.selectionCapped', { count: limit })}
      </span>
      {actions ? <span className="flex gap-3">{actions}</span> : null}
    </div>
  )
}

/** A selection bar's text action: caption type, no chrome, ink on hover. */
function SelectionBarAction({ className, ...props }: Omit<React.ComponentProps<typeof Button>, 'variant' | 'size'>) {
  return (
    <Button
      variant="bare"
      size="sm"
      className={cn('p-0 text-caption font-medium text-ink-soft hover:bg-transparent hover:text-ink', className)}
      {...props}
    />
  )
}

export { SelectionBar, SelectionBarAction }
