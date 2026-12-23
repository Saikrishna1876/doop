import { useState } from 'react'
import type { Frame } from '../../shared/types'
import {
  FRAME_STATUS_CATEGORIES,
  frameStatusOf,
  isReopened,
  isSignOff,
  type FrameStatus,
  type FrameStatusCategory,
} from '../../shared/frameStatuses'
import { setFramesStatus, useFrameStatuses } from '../lib/frameApproval'
import { canApproveOpenCanvas, useStore } from '../lib/store'
import { getLocale, useT, type PlainMessageKey, type Translate } from '../lib/i18n'
import { useFrameSaves } from '../lib/frameSaves'
import { Badge } from './ui/badge'
import { Dot } from './ui/dot'
import { ClockIcon } from './ui/icons'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from './ui/select'
import { Tooltip } from './ui/tooltip'

export const CATEGORY_LABEL: Record<FrameStatusCategory, PlainMessageKey> = {
  draft: 'stage.statusCategoryDraft',
  review: 'stage.statusCategoryReview',
  approved: 'stage.statusCategoryApproved',
  done: 'stage.statusCategoryDone',
}

const CATEGORY_HINT: Record<FrameStatusCategory, PlainMessageKey> = {
  draft: 'stage.statusHintDraft',
  review: 'stage.statusHintReview',
  approved: 'stage.statusHintApproved',
  done: 'stage.statusHintDone',
}

/** Who set the frame's status (and through which agent), and when; for a
 *  sign-off an edit reopened, who had approved it. */
function statusLine(t: Translate, frame: Frame): string | undefined {
  const approval = frame.approval
  if (!approval) return undefined
  const name = approval.approvedVia
    ? t('stage.approverVia', { name: approval.approvedBy, agent: approval.approvedVia })
    : approval.approvedBy
  const vars = { name, date: new Date(approval.approvedAt).toLocaleString(getLocale()) }
  return isReopened(approval) ? t('stage.previouslyApprovedByOn', vars) : t('stage.statusSetByOn', vars)
}

export function StatusDot({ status }: { status: FrameStatus }) {
  return <Dot size="md" style={{ color: status.color }} />
}

/** The frame's status as a tag, shown once it has left the first draft status. */
export function FrameApprovalBadge({ frame, compact = false }: { frame: Frame; compact?: boolean }) {
  const t = useT()
  const statuses = useFrameStatuses()
  if (!frame.approval) return null
  const status = frameStatusOf(frame.approval, statuses)
  const reopened = isReopened(frame.approval)
  const label = reopened ? t('stage.changedSinceApproval') : status.name
  return (
    <Badge
      tone={reopened ? 'banned' : 'outline'}
      className="shrink-0"
      title={`${label} · ${statusLine(t, frame)}`}
      aria-label={label}
      data-status={status.id}
    >
      {reopened ? <ClockIcon className="size-3" aria-hidden /> : <StatusDot status={status} />}
      {!compact && label}
    </Badge>
  )
}

/** The Inspector's status picker: every status of the canvas, grouped by category. */
export function FrameApprovalControl({
  frame,
  hasUnsavedChanges = false,
}: {
  frame: Frame
  hasUnsavedChanges?: boolean
}) {
  const t = useT()
  const statuses = useFrameStatuses()
  const [saving, setSaving] = useState(false)
  const streaming = useStore((s) => !!s.streams[frame.id])
  /* a workspace may keep sign-off to approvers: editors see it, but cannot change it */
  const approver = useStore(canApproveOpenCanvas)
  const pendingSave = useFrameSaves((s) => !!s.pending[frame.id])
  const awaitingChanges = streaming || pendingSave || hasUnsavedChanges
  const current = frameStatusOf(frame.approval, statuses)
  const reopened = isReopened(frame.approval)
  const line = statusLine(t, frame)
  async function pick(id: string) {
    const status = statuses.find((s) => s.id === id)
    if (!status) return
    setSaving(true)
    try {
      await setFramesStatus([frame], status)
    } finally {
      setSaving(false)
    }
  }
  const groups = FRAME_STATUS_CATEGORIES.map((category) => ({
    category,
    items: statuses.filter((s) => s.category === category),
  })).filter((g) => g.items.length)
  return (
    <div className="flex flex-col gap-2">
      <Tooltip label={line} side="left">
        <div className="flex items-center justify-between gap-2">
          <span className="text-label text-ink-faint">{t('stage.status')}</span>
          <Select value={current.id} onValueChange={(id) => void pick(id)} disabled={!approver || saving}>
            <SelectTrigger size="sm" className="min-w-[150px]" aria-label={t('stage.status')} aria-busy={saving}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent align="end">
              {groups.map((group, index) => (
                <SelectGroup key={group.category}>
                  {index > 0 && <SelectSeparator />}
                  <div className="px-2.5 pt-1.5 pb-1 text-caption text-ink-faint">
                    {t(CATEGORY_LABEL[group.category])}
                  </div>
                  {group.items.map((status) => (
                    <SelectItem
                      key={status.id}
                      value={status.id}
                      disabled={isSignOff(status.category) && awaitingChanges && status.id !== current.id}
                    >
                      <span className="flex items-center gap-2">
                        <StatusDot status={status} />
                        {status.name}
                      </span>
                    </SelectItem>
                  ))}
                </SelectGroup>
              ))}
              {!isSignOff(current.category) && awaitingChanges && (
                <p className="max-w-48 px-2.5 py-1.5 text-caption text-ink-faint">{t('stage.approvalWait')}</p>
              )}
            </SelectContent>
          </Select>
        </div>
      </Tooltip>
      {reopened && (
        <div>
          <FrameApprovalBadge frame={frame} />
        </div>
      )}
      <p className="text-caption text-ink-faint">
        {!approver
          ? t('stage.approvalApproversOnly')
          : reopened
            ? t('stage.approvalChanged')
            : t(CATEGORY_HINT[current.category])}
      </p>
      {line && !reopened && <p className="text-caption text-ink-faint">{line}</p>}
      {saving && (
        <p role="status" className="text-caption text-ink-faint">
          {t('stage.saving')}
        </p>
      )}
    </div>
  )
}
