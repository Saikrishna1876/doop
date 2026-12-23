import { optionalFormats } from './optionalFormats'
import type { importPdf } from '../lib/pdfImport'
import type { Translate } from '../lib/i18n'

/** A server-rendered, whole-frame file. Some formats also accept a drop
 *  (one frame per page) or return conversion details with the download. */
export interface FileFormat {
  id: string
  label: string
  url(frameId: string): string
  clipboard?: {
    accepts(file: File): boolean
    validate(file: File): void
    read: typeof importPdf
    failure: string
  }
  details?(t: Translate): {
    icon: string
    format: string
    title: string
    lede: string
    heading: string
    hint: string
    empty: string
    download: string
    ready(count: number): string
  }
}

export const formats: readonly FileFormat[] = optionalFormats
