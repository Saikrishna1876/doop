// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Frame } from '../shared/types'
import { MAX_PDF_FRAMES } from '../shared/pdfLimits'
import { useExportTargets } from '../src/integrations/optionalIntegrations'
import { ExportModal } from '../src/components/ExportModal'
import { api } from '../src/lib/api'
import { posthog } from '../src/lib/posthog'
import { useStore } from '../src/lib/store'
import { downloadFramesPdf, downloadFramesPrintPdf } from '../src/lib/frameExport'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/lib/frameExport', () => ({
  downloadFramesPdf: vi.fn(async () => {}),
  downloadFramesPrintPdf: vi.fn(async () => {}),
}))
vi.mock('../src/integrations/optionalIntegrations', () => ({
  optionalIntegrations: [],
  useExportTargets: vi.fn(() => []),
}))
vi.mock('../src/integrations/optionalMessages', () => ({ en: {}, ptBR: {}, zhCN: {}, ru: {} }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const base: Frame = {
  id: 'a',
  canvasId: 'canvas',
  name: 'Poster',
  x: 0,
  y: 0,
  width: 100,
  height: 100,
  html: '',
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'me',
}
const frames = [base, { ...base, id: 'b', name: 'Flyer' }]
let container: HTMLDivElement
let root: Root
const onClose = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
  useStore.setState({ canvas: null })
})

async function open(framesToExport: Frame[] = frames, readOnly = false): Promise<Element> {
  await act(async () => {
    root.render(<ExportModal readOnly={readOnly} frames={framesToExport} initialSelection={[]} onClose={onClose} />)
  })
  return document.querySelector('[role="dialog"]')!
}

function card(dialog: Element, title: string): HTMLButtonElement {
  return Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.includes(title))!
}

function checkboxes(dialog: Element): HTMLInputElement[] {
  return Array.from(dialog.querySelectorAll<HTMLInputElement>('[aria-label="Frames to export"] input[type="checkbox"]'))
}

function buttonNamed(dialog: Element, name: string): HTMLButtonElement | undefined {
  return Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent === name)
}

async function click(el: Element | undefined) {
  await act(async () => {
    ;(el as HTMLElement).click()
  })
}

it('passes the opening selection to a custom dialog after leaving another checklist', async () => {
  vi.mocked(useExportTargets).mockReturnValue([
    {
      id: 'example',
      title: 'Send selection',
      blurb: 'Example destination',
      icon: null,
      frameTitle: () => 'Send selection',
      frameHint: 'Example destination',
      Dialog: ({ frames: chosen }) => <div data-sent>{chosen.map((frame) => frame.id).join(',')}</div>,
    },
  ])
  try {
    await act(async () => root.render(<ExportModal frames={frames} initialSelection={['b']} onClose={onClose} />))
    const dialog = document.querySelector('[role="dialog"]')!
    await click(card(dialog, 'PDF document'))
    await click(checkboxes(dialog)[1])
    await click(card(dialog, 'Back'))
    await click(card(dialog, 'Send selection'))
    expect(document.querySelector('[data-sent]')?.textContent).toBe('b')
  } finally {
    vi.mocked(useExportTargets).mockReturnValue([])
  }
})

it('says so when there is nothing to export', async () => {
  const dialog = await open([])
  expect(dialog.textContent).toContain('Nothing to export yet')
})

it('lists PDF pages in reading order and downloads the checked frames as one PDF', async () => {
  const row = [
    { ...base, id: 'right', name: 'Right', x: 400 },
    { ...base, id: 'left', name: 'Left', x: 0 },
  ]
  const dialog = await open(row)
  await click(card(dialog, 'PDF document'))
  expect(dialog.textContent).toContain('Export as PDF')
  expect(posthog.capture).toHaveBeenCalledExactlyOnceWith('frames_export_picked', {
    destination: 'pdf',
    frame_count: 2,
  })
  const names = Array.from(dialog.querySelectorAll('[aria-label="Frames to export"] label .font-medium')).map(
    (b) => b.textContent,
  )
  expect(names).toEqual(['Left', 'Right'])
  await click(buttonNamed(dialog, 'Download PDF (2 pages)'))
  expect(downloadFramesPdf).toHaveBeenCalledExactlyOnceWith('canvas', [row[1], row[0]])
  expect(onClose).toHaveBeenCalledOnce()
})

it('keeps the PDF in the listed order when a frame is unchecked', async () => {
  /* on its own, without A leading the first row, reading order would put C before B */
  const layout = [
    { ...base, id: 'a', name: 'A', x: 0, y: 0 },
    { ...base, id: 'b', name: 'B', x: 200, y: 30 },
    { ...base, id: 'c', name: 'C', x: 50, y: 60 },
  ]
  const dialog = await open(layout)
  await click(card(dialog, 'PDF document'))
  const names = Array.from(dialog.querySelectorAll('[aria-label="Frames to export"] label .font-medium')).map(
    (b) => b.textContent,
  )
  expect(names).toEqual(['A', 'B', 'C'])
  await click(checkboxes(dialog)[0])
  await click(buttonNamed(dialog, 'Download PDF (2 pages)'))
  expect(vi.mocked(downloadFramesPdf).mock.calls[0]?.[1].map((frame) => frame.id)).toEqual(['b', 'c'])
})

it('holds a PDF over the frame limit on the checklist until enough frames are unchecked', async () => {
  const many = Array.from({ length: MAX_PDF_FRAMES + 2 }, (_, i) => ({
    ...base,
    id: `f${i}`,
    name: `F${i}`,
    x: i * 200,
  }))
  const dialog = await open(many)
  await click(card(dialog, 'PDF document'))
  const action = () =>
    Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.startsWith('Download PDF'))!
  expect(action().disabled).toBe(true)
  expect(dialog.textContent).toContain(`A PDF holds at most ${MAX_PDF_FRAMES} frames. Uncheck 2 frames to download.`)
  await click(checkboxes(dialog)[0])
  expect(dialog.textContent).toContain('Uncheck 1 frame to download.')
  await click(checkboxes(dialog)[1])
  expect(action().disabled).toBe(false)
  await click(action())
  expect(vi.mocked(downloadFramesPdf).mock.calls[0]?.[1]).toHaveLength(MAX_PDF_FRAMES)
  expect(onClose).toHaveBeenCalledOnce()
})

it('preserves edits and focus across an earlier ink save and exports only after the last save', async () => {
  const { hex, input, download } = await printDialog()
  let finishFirst!: () => void
  let finishLast!: () => void
  const first = new Promise<void>((resolve) => {
    finishFirst = resolve
  })
  const last = new Promise<void>((resolve) => {
    finishLast = resolve
  })
  const write = vi
    .spyOn(api, 'setPrintColors')
    .mockImplementationOnce(async (_id, printColors) => {
      await first
      return { printColors }
    })
    .mockImplementationOnce(async (_id, printColors) => {
      await last
      return { printColors }
    })
  editInk(input, '25')
  await act(async () => input.blur())
  expect(write).toHaveBeenCalledTimes(1)
  editInk(input, '75')
  await act(async () => finishFirst())
  expect(document.activeElement).toBe(input)
  expect(input.value).toBe('75')
  await click(download)
  expect(write.mock.calls[1]?.[1]).toEqual([{ hex, cmyk: { c: 75, m: 0, y: 0, k: 0 } }])
  expect(downloadFramesPrintPdf).not.toHaveBeenCalled()
  await act(async () => finishLast())
  expect(downloadFramesPrintPdf).toHaveBeenCalledOnce()
})

async function printDialog(readOnly = false) {
  const hex = '#3498db'
  useStore.getState().setCanvas({ id: 'canvas', name: 'Proof', frames, createdAt: 0, updatedAt: 0 })
  vi.spyOn(api, 'printProfiles').mockResolvedValue({ profiles: [] })
  vi.spyOn(api, 'printColors').mockResolvedValue({ colors: [{ hex, uses: 1 }], printColors: [] })
  const dialog = await open(frames, readOnly)
  await click(card(dialog, 'Print PDF (CMYK)'))
  const input = dialog.querySelector<HTMLInputElement>('[aria-label="C ink, %"]')!
  const download = buttonNamed(dialog, 'Download print PDF')!
  return { dialog, input, download, hex }
}

it('keeps ink fields disabled for read-only access and still downloads the print PDF', async () => {
  const write = vi.spyOn(api, 'setPrintColors')
  const { input, download } = await printDialog(true)
  expect(input.disabled).toBe(true)
  await click(download)
  expect(write).not.toHaveBeenCalled()
  expect(downloadFramesPrintPdf).toHaveBeenCalledOnce()
})

function editInk(input: HTMLInputElement, value: string) {
  act(() => {
    input.focus()
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

it('aborts a pending ink save when closed and ignores a late reply', async () => {
  let finish!: () => void
  const pending = new Promise<void>((resolve) => {
    finish = resolve
  })
  const write = vi.spyOn(api, 'setPrintColors').mockImplementation(async (_id, printColors) => {
    await pending
    return { printColors }
  })
  const { dialog, input, download } = await printDialog()
  editInk(input, '25')
  await click(download)
  expect(write).toHaveBeenCalledOnce()
  await click(dialog.querySelector('[aria-label="Close"]')!)
  expect(onClose).toHaveBeenCalledOnce()
  expect(write.mock.calls[0]?.[2]?.aborted).toBe(true)
  await act(async () => finish())
  expect(downloadFramesPrintPdf).not.toHaveBeenCalled()
  expect(useStore.getState().canvas?.printColors).toBeUndefined()
})

it('allows a retry after an ink request times out', async () => {
  const timer = new AbortController()
  const { dialog, input, download } = await printDialog()
  const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(timer.signal)
  const write = vi
    .spyOn(api, 'setPrintColors')
    .mockImplementationOnce(
      async (_id, _colors, signal) =>
        new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason))),
    )
    .mockImplementation(async (_id, printColors) => ({ printColors }))
  editInk(input, '25')
  await click(download)
  expect(timeout).toHaveBeenCalledWith(10_000)
  await act(async () => timer.abort())
  expect(download.disabled).toBe(false)
  expect(dialog.querySelector('[role="alert"]')?.textContent).toContain('Could not read or save')
  expect(downloadFramesPrintPdf).not.toHaveBeenCalled()
  timeout.mockRestore()
  await click(download)
  expect(write).toHaveBeenCalledTimes(2)
  expect(downloadFramesPrintPdf).toHaveBeenCalledOnce()
})
