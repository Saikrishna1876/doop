import { useId, useState } from 'react'
import { Download } from 'lucide-react'
import type { Notice, NoticeDetails } from '../lib/store'
import { useT } from '../lib/i18n'
import { formats } from '../integrations/formats'
import { AppIcon } from './ui/brand-mark'
import { Button } from './ui/button'
import { Textarea } from './ui/textarea'
import { Modal, ModalActions, ModalLede, ModalTitle } from './ui/modal'
import { Toast, ToastAction, ToastSpinner } from './ui/toast'

/** Keep expanded details open even after the transient notice expires. */
export function NoticeToast({ notice }: { notice: Notice | null }) {
  const t = useT()
  const fieldId = useId()
  const [details, setDetails] = useState<NoticeDetails | null>(null)
  const copy = formats.find((format) => format.id === details?.kind)?.details?.(t)
  return (
    <>
      {notice && !details && (
        <Toast>
          {notice.busy && <ToastSpinner />}
          <span className="min-w-0">{notice.text}</span>
          {notice.details && (
            <ToastAction onClick={() => setDetails(notice.details ?? null)}>{t('common.details')}</ToastAction>
          )}
        </Toast>
      )}
      {details && (
        <Modal size="lg" className="p-6 sm:p-8" onClose={() => setDetails(null)}>
          <div className="flex items-start gap-4">
            <span className="shrink-0">
              {copy ? <img src={copy.icon} width={48} height={48} alt="" /> : <AppIcon brand="pdf" size={48} />}
            </span>
            <div className="min-w-0">
              <ModalTitle className="text-title leading-tight">{details.title}</ModalTitle>
              <ModalLede className="mt-2 max-w-md">{copy?.lede ?? t('panels.exportPrintDetailsLede')}</ModalLede>
            </div>
          </div>
          {copy && !!details.downloads?.length && (
            <div className="my-6 max-h-52 overflow-y-auto rounded-card border border-line divide-y divide-line">
              {details.downloads.map((file, index) => (
                <div key={index} className="flex flex-wrap items-center justify-between gap-3 bg-paper px-4 py-4">
                  <div className="min-w-0 flex-1">
                    <p className="break-all text-copy font-medium text-ink">{file.name}</p>
                    <p className="mt-1 text-caption text-ink-soft">
                      {copy.format} ·{' '}
                      {file.size >= 1_000_000
                        ? `${(file.size / 1_000_000).toFixed(1)} MB`
                        : `${Math.max(1, Math.round(file.size / 1000))} KB`}
                    </p>
                  </div>
                  <Button variant="primary" onClick={file.save}>
                    <Download />
                    {copy.download}
                  </Button>
                </div>
              ))}
            </div>
          )}
          <div className="mt-6">
            <label htmlFor={fieldId} className="block text-copy font-medium text-ink">
              {copy?.heading ?? t('panels.exportPrintPreflight')}
            </label>
            <p className="mt-1 mb-3 text-body text-ink-soft">{copy?.hint ?? t('panels.exportPrintPreflightHint')}</p>
            <Textarea
              id={fieldId}
              readOnly
              value={details.items.length ? details.items.map((item) => `• ${item}`).join('\n\n') : copy?.empty}
              className="min-h-48 resize-y bg-paper p-4 text-copy leading-relaxed desktop:text-copy/6"
            />
          </div>
          <ModalActions className="mt-5">
            <Button onClick={() => setDetails(null)}>{t('common.close')}</Button>
          </ModalActions>
        </Modal>
      )}
    </>
  )
}
