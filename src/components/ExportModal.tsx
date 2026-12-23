import { useEffect, useRef, useState, type ReactNode } from 'react'
import { api } from '../lib/api'
import { PrintColors, type InkWrite } from './PrintColors'
import type { Frame } from '../../shared/types'
import { navigate } from '../lib/navigate'
import { readingOrder } from '../../shared/frameOrder'
import { MAX_PDF_FRAMES } from '../../shared/pdfLimits'
import {
  downloadFrameExports,
  downloadFramesPdf,
  downloadFramesPrintPdf,
  type PrintPdfOptions,
} from '../lib/frameExport'
import { DEFAULT_BLEED_MM } from '../../shared/printSizes'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/select'
import { useExportTargets } from '../integrations/optionalIntegrations'
import type { ExportChecklist, ExportTarget } from '../integrations'
import { ImportStepFooter, ImportStepHeader, SourcePicker } from './ImportSources'
import { Button } from './ui/button'
import { FrameThumb } from './FramePreview'
import { Checkbox } from './ui/checkbox'
import { AppIcon } from './ui/brand-mark'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { SelectionBar, SelectionBarAction } from './ui/selection-bar'
import { useT, type Translate } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { trackExport } from '../lib/exportEvents'
import { posthog } from '../lib/posthog'
import { useChecklist } from '../hooks/use-checklist'

function checklistCopy(t: Translate, destination: string, count: number, target?: ExportTarget): ExportChecklist {
  if (target && 'checklist' in target) return target.checklist(count)
  switch (destination) {
    case 'pdf':
      return {
        icon: <AppIcon brand="pdf" size={40} />,
        title: t('panels.exportPdfTitle'),
        lede: t('panels.exportPdfLede'),
        note: t('panels.exportPdfHint'),
        action: count > 1 ? t('panels.exportDownloadPdfPages', { count }) : t('panels.exportDownloadPdf'),
      }
    case 'print':
      return {
        icon: <AppIcon brand="pdf" size={40} />,
        title: t('panels.exportPrintTitle'),
        lede: t('panels.exportPrintLede'),
        action: t('panels.exportPrintAction'),
      }
    default:
      throw new Error('Unknown export destination')
  }
}

/**
 * The top bar's Export, in two steps: a picker of destinations mirroring the
 * import modal's source cards, then the page's frames as a checklist (the
 * canvas selection pre-checked, or every frame when nothing is selected).
 * A PDF binds the checked frames into one document, a page per frame in
 * reading order. An integration can open its own dialog immediately.
 */
export function ExportModal({
  frames,
  initialSelection,
  readOnly = true,
  onClose,
}: {
  /** every frame on the current page, in layer order */
  frames: Frame[]
  /** frame ids checked when the modal opens; empty checks them all */
  initialSelection: string[]
  readOnly?: boolean
  onClose: () => void
}) {
  const targets = useExportTargets()
  const [destination, setDestination] = useState<string | null>(null)
  const target = targets.find((item) => item.id === destination)
  const [dialog, setDialog] = useState<{
    Dialog: React.ComponentType<{ frames: Frame[]; onClose(): void }>
    frames: Frame[]
  } | null>(null)
  /* a PDF's pages follow reading order, so the list shows that order and
     the PDF takes the checked frames in exactly that order (re-sorting only
     the checked ones could regroup the rows) */
  const paged = destination === 'pdf' || destination === 'print'
  const listed = paged ? readingOrder(frames) : frames
  const colorSave = useRef<Promise<boolean>>(Promise.resolve(true))
  const failedColors = useRef(new Map<string, InkWrite>())
  const inkSession = useRef<AbortController | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    inkSession.current = controller
    return () => controller.abort()
  }, [])
  const [colorSaveError, setColorSaveError] = useState(false)
  const [waitingForColors, setWaitingForColors] = useState(false)
  const [print, setPrint] = useState<PrintPdfOptions>({ bleedMm: DEFAULT_BLEED_MM, cropMarks: true, pdfx: 'x4' })
  const pdfLimit = paged ? MAX_PDF_FRAMES : undefined
  const {
    selected,
    capped,
    set: setSelected,
    checkbox,
  } = useChecklist(
    listed.map((frame) => frame.id),
    { initial: () => (initialSelection.length ? initialSelection : frames.map((frame) => frame.id)), limit: pdfLimit },
  )
  const chosen = listed.filter((frame) => selected.has(frame.id))
  /* the server refuses a longer PDF: keep the checklist open until it fits */
  const overPdfLimit = paged && chosen.length > MAX_PDF_FRAMES
  const t = useT()
  if (dialog) return <dialog.Dialog frames={dialog.frames} onClose={onClose} />

  function pick(id: string) {
    posthog.capture('frames_export_picked', { destination: id, frame_count: frames.length })
    const picked = targets.find((item) => item.id === id)
    if (picked && 'Dialog' in picked) {
      // Always use the opening selection, even after clearing another checklist.
      const selectedFrames = initialSelection.length
        ? frames.filter((frame) => initialSelection.includes(frame.id))
        : frames
      trackExport(id, selectedFrames.length, 'export_modal')
      setDialog({ Dialog: picked.Dialog, frames: selectedFrames })
    } else setDestination(id)
  }

  function queueSave(hex: string, write: InkWrite) {
    const session = inkSession.current?.signal
    colorSave.current = colorSave.current.then(async () => {
      if (!session || session.aborted) return false
      const saved = await write(AbortSignal.any([session, AbortSignal.timeout(10_000)]))
      if (session.aborted) return false
      if (saved) failedColors.current.delete(hex)
      else failedColors.current.set(hex, write)
      setColorSaveError(failedColors.current.size > 0)
      return saved
    })
    return colorSave.current
  }

  async function run() {
    if (!destination || !chosen.length || overPdfLimit) return
    if (destination === 'print' && !readOnly) {
      const session = inkSession.current?.signal
      // Some browsers keep focus in a number input when a button is clicked.
      if (document.activeElement instanceof HTMLInputElement) document.activeElement.blur()
      setWaitingForColors(true)
      // Retry earlier failures, including rows no longer in the selection. A new
      // failure should return control to the user rather than start another wait.
      const retries = [...failedColors.current]
      await colorSave.current
      for (const [hex, write] of retries) {
        if (failedColors.current.get(hex) === write) await queueSave(hex, write)
      }
      if (session?.aborted) return
      setWaitingForColors(false)
      if (failedColors.current.size) return
    }
    trackExport(destination === 'print' ? 'print-pdf' : destination, chosen.length, 'export_modal')
    if (destination === 'pdf') void downloadFramesPdf(chosen[0]!.canvasId, chosen)
    else if (destination === 'print') void downloadFramesPrintPdf(chosen[0]!.canvasId, chosen, print)
    else if (target && 'format' in target) void downloadFrameExports(chosen, target.format)
    else if (target && 'send' in target) void target.send(chosen)
    onClose()
  }

  function openIntegrations() {
    onClose()
    navigate('/integrations')
  }

  if (!frames.length) {
    return (
      <Modal size="sm" onClose={onClose}>
        <ModalTitle>{t('panels.exportNothing')}</ModalTitle>
        <ModalLede>{t('panels.exportNothingLede')}</ModalLede>
        <ModalActions>
          <Button variant="ghost" onClick={onClose}>
            {t('common.close')}
          </Button>
        </ModalActions>
      </Modal>
    )
  }

  let body: ReactNode
  if (destination === null) {
    body = (
      <SourcePicker
        title={t('tools.exportTitle')}
        lede={t('tools.exportLede')}
        onPick={pick}
        sources={[
          ...targets.filter((item) => item.first),
          {
            id: 'pdf',
            title: t('tools.exportPdfSource'),
            blurb: t('tools.exportPdfSourceBlurb'),
            icon: <AppIcon brand="pdf" />,
          },
          {
            id: 'print',
            title: t('panels.exportPrintSource'),
            blurb: t('panels.exportPrintSourceBlurb'),
            icon: <AppIcon brand="pdf" />,
          },
          ...targets.filter((item) => !item.first),
        ]}
      />
    )
  } else if (target?.connectStep) {
    body = target.connectStep(() => setDestination(null), openIntegrations)
  } else {
    const copy = checklistCopy(t, destination, chosen.length, target)
    const checklist = (
      <>
        <SelectionBar
          className="mt-5"
          count={chosen.length}
          total={frames.length}
          limit={pdfLimit}
          capped={capped}
          actions={
            <>
              <SelectionBarAction onClick={() => setSelected(new Set(frames.map((frame) => frame.id)))}>
                {t('panels.exportSelectAll')}
              </SelectionBarAction>
              <SelectionBarAction onClick={() => setSelected(new Set())}>{t('panels.exportClear')}</SelectionBarAction>
            </>
          }
        />
        <div
          className={cn(
            'rounded-panel bg-surface shadow-ring',
            destination === 'print'
              ? 'overflow-clip'
              : 'max-h-[calc(100dvh-390px)] overflow-y-auto sm:max-h-[min(350px,calc(100vh-390px))]',
          )}
          role="group"
          aria-label={t('panels.exportFramesAria')}
        >
          {listed.map((frame) => (
            <label
              key={frame.id}
              className="relative grid min-h-[60px] cursor-pointer grid-cols-[20px_64px_minmax(0,1fr)] items-center gap-3 border-b border-line-soft px-4 py-2.5 transition-colors select-none last:border-b-0 hover:bg-sub"
            >
              <Checkbox {...checkbox(frame.id)} />
              <FrameThumb frameId={frame.id} />
              <span className="min-w-0">
                <span className="block truncate text-copy font-medium text-ink">
                  {frame.name || t('panels.exportUntitled')}
                </span>
                <span className="block font-mono text-caption text-ink-faint">
                  {Math.round(frame.width)} × {Math.round(frame.height)}
                </span>
              </span>
            </label>
          ))}
        </div>
        {destination === 'print' && (
          <>
            <PrintOptionsRow value={print} onChange={setPrint} />
            {chosen[0] && (
              <PrintColors
                queueSave={readOnly ? undefined : queueSave}
                canvasId={chosen[0].canvasId}
                frameIds={chosen.map((frame) => frame.id)}
              />
            )}
          </>
        )}
        {(overPdfLimit || copy.note) && (
          <p className={cn('mt-2 px-0.5 text-caption', overPdfLimit ? 'text-accent-ink' : 'text-ink-faint')}>
            {overPdfLimit
              ? `${t('panels.exportPdfMax', { count: MAX_PDF_FRAMES })} ${t('panels.exportUncheck', { count: chosen.length - MAX_PDF_FRAMES })}`
              : copy.note}
          </p>
        )}
      </>
    )
    body = (
      <>
        <ImportStepHeader icon={copy.icon} title={copy.title} lede={copy.lede} />
        {destination === 'print' ? (
          <div className="print-export-scroll -mx-2 min-h-0 overflow-y-auto overscroll-contain px-2 pb-1">
            <fieldset className="min-w-0" disabled={waitingForColors}>
              {checklist}
            </fieldset>
            {!readOnly && colorSaveError && (
              <p role="alert" className="mt-2 text-caption text-accent-ink">
                {t('panels.exportPrintColorsFailed')}
              </p>
            )}
          </div>
        ) : (
          checklist
        )}
        <ImportStepFooter backDisabled={waitingForColors} onBack={() => setDestination(null)}>
          <Button
            variant="primary"
            disabled={!chosen.length || overPdfLimit || waitingForColors}
            onClick={() => void run()}
          >
            {copy.action}
          </Button>
        </ImportStepFooter>
      </>
    )
  }

  return (
    <Modal
      size="lg"
      className={
        destination === 'print'
          ? 'grid grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden px-[18px] sm:max-w-[704px] sm:px-[26px]'
          : undefined
      }
      onClose={() => {
        inkSession.current?.abort()
        onClose()
      }}
    >
      {body}
    </Modal>
  )
}

const BLEEDS = [0, 2, 3, 5] as const

/** The print PDF's bleed, crop marks and PDF/X version, under its checklist. */
function PrintOptionsRow({ value, onChange }: { value: PrintPdfOptions; onChange: (next: PrintPdfOptions) => void }) {
  const t = useT()
  const [profiles, setProfiles] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    let alive = true
    api.printProfiles().then(
      (out) => alive && setProfiles(out.profiles),
      () => undefined,
    )
    return () => {
      alive = false
    }
  }, [])
  const profile = value.profile ?? profiles[0]?.id
  return (
    <section className="mt-5 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-3 gap-y-3 text-caption text-ink-soft">
      <h3 className="col-span-full text-lead font-medium text-ink">{t('panels.exportPrintSettings')}</h3>
      {profiles.length > 0 && profile && (
        <span className="col-span-full grid min-w-0 gap-1.5">
          {t('panels.exportPrintProfile')}
          <Select value={profile} onValueChange={(next) => onChange({ ...value, profile: next })}>
            <SelectTrigger
              size="sm"
              className="h-auto min-h-8 w-full bg-sub py-1.5 *:data-[slot=select-value]:whitespace-normal"
              aria-label={t('panels.exportPrintProfile')}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {profiles.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </span>
      )}
      <span className="grid min-w-0 gap-1.5">
        {t('panels.exportPrintPdfx')}
        <Select
          value={value.pdfx}
          onValueChange={(next) => onChange({ ...value, pdfx: next === 'x1a' ? 'x1a' : 'x4' })}
        >
          <SelectTrigger size="sm" className="w-full bg-sub" aria-label={t('panels.exportPrintPdfx')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="x4">{t('panels.exportPrintX4')}</SelectItem>
            <SelectItem value="x1a">{t('panels.exportPrintX1a')}</SelectItem>
          </SelectContent>
        </Select>
      </span>
      <label className="flex h-8 cursor-pointer items-center gap-2">
        <Checkbox checked={value.cropMarks} onChange={() => onChange({ ...value, cropMarks: !value.cropMarks })} />
        {t('panels.exportPrintMarks')}
      </label>
      <span className="col-span-full grid min-w-0 gap-1.5">
        {t('panels.exportPrintBleed')}
        <Select value={String(value.bleedMm)} onValueChange={(next) => onChange({ ...value, bleedMm: Number(next) })}>
          <SelectTrigger size="sm" className="w-full bg-sub" aria-label={t('panels.exportPrintBleed')}>
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {BLEEDS.map((mm) => (
              <SelectItem key={mm} value={String(mm)}>
                {mm === 0 ? t('panels.exportPrintBleedNone') : `${mm} mm`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </span>
    </section>
  )
}
