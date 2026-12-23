// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { importSources } from '../src/components/importSourceList'
import { splitIncoming } from '../src/lib/frameClipboard'
import { translateIn } from '../src/lib/i18n'

vi.mock('../src/integrations/optionalIntegrations', () => ({ optionalIntegrations: [], useExportTargets: () => [] }))
vi.mock('../src/integrations/optionalFormats', () => ({ optionalFormats: [] }))
vi.mock('../src/integrations/optionalMessages', () => ({ en: {}, ptBR: {}, zhCN: {}, ru: {} }))

it('offers the standard sources and handles ordinary drops with no extra integrations', () => {
  expect(importSources().map((source) => source.id)).toEqual(['website', 'storybook', 'liveapp', 'github'])
  const pdf = new File([], 'page.pdf', { type: 'application/pdf' })
  const svg = new File([], 'vector.svg', { type: 'image/svg+xml' })
  expect(splitIncoming([pdf, svg])).toEqual({ images: [], pdfs: [pdf], vectors: [svg], markup: null })
  expect(translateIn('en', 'tools.exportPdfSource')).toBe('PDF document')
  expect(translateIn('pt-BR', 'tools.exportPdfSource')).toBe('Documento PDF')
})
