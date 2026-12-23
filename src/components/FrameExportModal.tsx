import { readingOrder } from '../../shared/frameOrder'
import type { Frame } from '../../shared/types'
import { navigate } from '../lib/navigate'
import {
  downloadElementExport,
  downloadFrameExport,
  downloadFrameExports,
  downloadFrameHtml,
  downloadFramesPdf,
  type ElementTarget,
  type FrameExportFormat,
} from '../lib/frameExport'
import { setExportSettings, useExportSettings } from '../lib/exportSettings'
import { useStore } from '../lib/store'
import { ExportOptions } from './ExportOptions'
import { Fragment, useState } from 'react'
import { useExportTargets } from '../integrations/optionalIntegrations'
import type { ExportTarget } from '../integrations'
import { AppIcon } from './ui/brand-mark'
import { Button } from './ui/button'
import { ChoiceList, ChoiceRow } from './ui/choice-list'
import { ImportIcon } from './ui/icons'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { useT } from '@/lib/i18n'
import { trackExport } from '../lib/exportEvents'

/** A frame's own export, or one element's: the scale to render at, then
 *  its formats and destinations as a list, each row downloads or sends. */
export function FrameExportModal({
  frame: shown,
  groupFrames,
  element,
  onClose,
}: {
  frame: Frame
  /** the selection the menu acts on; the PDF binds all of it, a page per
   *  frame in reading order */
  groupFrames?: Frame[]
  /** one element of the frame instead of the whole of it: images and SVG
   *  only, no PDF or destinations */
  element?: ElementTarget
  onClose: () => void
}) {
  /* the live frame: the prop is a snapshot from the menu that opened us, and a
     Layers row hands over the copy it last drew, which a move leaves behind */
  const frame = useStore((s) => s.canvas?.frames.find((f) => f.id === shown.id)) ?? shown
  const group = groupFrames ?? [frame]
  const targets = useExportTargets()
  const [dialog, setDialog] = useState<{
    Dialog: React.ComponentType<{ frames: Frame[]; onClose(): void }>
    frames: Frame[]
  } | null>(null)
  const t = useT()
  const settings = useExportSettings()
  if (dialog) return <dialog.Dialog frames={dialog.frames} onClose={onClose} />

  /* the row picked is remembered as the format, so the Inspector's Export
     starts from it too */
  function download(format: FrameExportFormat) {
    if (format === 'png' || format === 'jpg' || format === 'svg') setExportSettings({ format })
    if (element) {
      trackExport(format, 1, 'element_menu', 'element')
      void downloadElementExport(frame, element, format, settings.scale)
    } else {
      trackExport(format, 1, 'frame_menu')
      void downloadFrameExport(frame, format, settings.scale)
    }
    onClose()
  }

  function downloadPdf() {
    setExportSettings({ format: 'pdf' })
    trackExport('pdf', group.length, 'frame_menu')
    void downloadFramesPdf(frame.canvasId, readingOrder(group))
    onClose()
  }

  function openIntegrations() {
    onClose()
    navigate('/integrations')
  }

  /* a frame's source with no render behind it: no scale, and not a pick the
     Inspector's image export could start from */
  function downloadHtml() {
    trackExport('html', 1, 'frame_menu')
    downloadFrameHtml(frame)
    onClose()
  }

  const downloadMark = <ImportIcon size="rail" />
  function row(target: ExportTarget) {
    if (target.disabledRow) return <Fragment key={target.id}>{target.disabledRow(openIntegrations)}</Fragment>
    return (
      <ChoiceRow
        key={target.id}
        icon={target.icon}
        title={target.frameTitle(group.length)}
        description={target.frameHint}
        trailing={'format' in target ? downloadMark : undefined}
        onClick={() => {
          trackExport(target.id, group.length, 'frame_menu')
          if ('Dialog' in target) {
            setDialog({ Dialog: target.Dialog, frames: group })
            return
          }
          if ('format' in target) void downloadFrameExports(group, target.format, settings.scale)
          else void target.send(group)
          onClose()
        }}
      />
    )
  }

  return (
    <Modal size="sm" onClose={onClose}>
      <ModalTitle className="break-words">
        {t('panels.frameExportTitle', { name: element?.name ?? frame.name })}
      </ModalTitle>
      <ModalLede>
        {element
          ? t('panels.elementExportLede')
          : (targets.find((target) => target.frameLede)?.frameLede ?? t('panels.frameExportLede'))}
      </ModalLede>
      <div className="mt-5">
        <ExportOptions value={settings} onChange={setExportSettings} withFormat={false} />
      </div>
      <ChoiceList className="mt-3">
        <ChoiceRow
          icon={<AppIcon brand="png" />}
          title={t('panels.frameExportPng')}
          description={t('panels.frameExportPngHint')}
          trailing={downloadMark}
          onClick={() => download('png')}
        />
        <ChoiceRow
          icon={<AppIcon brand="jpg" />}
          title={t('panels.frameExportJpg')}
          description={t('panels.frameExportJpgHint')}
          trailing={downloadMark}
          onClick={() => download('jpg')}
        />
        <ChoiceRow
          icon={<AppIcon brand="svg" />}
          title={t('panels.frameExportSvg')}
          description={t('panels.frameExportSvgHint')}
          trailing={downloadMark}
          onClick={() => download('svg')}
        />
        {!element && (
          <>
            {targets.filter((target) => 'format' in target).map(row)}
            <ChoiceRow
              icon={<AppIcon brand="pdf" />}
              title={
                group.length > 1
                  ? t('panels.frameExportPdfGroup', { count: group.length })
                  : t('panels.exportDownloadPdf')
              }
              description={group.length > 1 ? t('panels.frameExportPdfGroupHint') : t('panels.frameExportPdfHint')}
              trailing={downloadMark}
              onClick={downloadPdf}
            />
            {targets.filter((target) => !('format' in target)).map(row)}
          </>
        )}
        {!element && (
          <ChoiceRow
            icon={<AppIcon brand="html" />}
            title={t('panels.frameExportHtml')}
            description={t('panels.frameExportHtmlHint')}
            trailing={downloadMark}
            onClick={downloadHtml}
          />
        )}
      </ChoiceList>
      <ModalActions>
        <Button variant="ghost" onClick={onClose}>
          {t('common.cancel')}
        </Button>
      </ModalActions>
    </Modal>
  )
}
