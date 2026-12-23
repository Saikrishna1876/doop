// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import type { Frame } from '../shared/types'
import { setPostHogConnected } from '../src/integrations/posthog/heatmaps'
import { FrameContextMenu } from '../src/components/FrameContextMenu'
import { ContextMenu, ContextMenuTrigger } from '../src/components/ui/context-menu'
import { useStore } from '../src/lib/store'
import * as frameExport from '../src/lib/frameExport'
import { posthog } from '../src/lib/posthog'
import { useExportTargets } from '../src/integrations/optionalIntegrations'
import { actWaitFor } from './support/actWaitFor.ts'

vi.mock('../src/integrations/optionalIntegrations', () => ({
  optionalIntegrations: [],
  useExportTargets: vi.fn(() => []),
}))
vi.mock('../src/integrations/optionalMessages', () => ({ en: {}, ptBR: {}, ru: {}, zhCN: {} }))

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const frame: Frame = {
  id: 'export-frame',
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
let container: HTMLDivElement
let root: Root

beforeEach(() => {
  setPostHogConnected(false)
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.mocked(useExportTargets).mockReset()
  vi.restoreAllMocks()
})

async function openFrameMenu(target = frame): Promise<Element> {
  await act(async () => {
    root.render(
      <ContextMenu>
        <ContextMenuTrigger asChild>
          <button>Frame</button>
        </ContextMenuTrigger>
        <FrameContextMenu frame={target} at={{ current: { x: 0, y: 0 } }} />
      </ContextMenu>,
    )
  })
  await act(async () => {
    container
      .querySelector('button')!
      .dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2 }))
  })
  return document.querySelector('[role="menu"]')!
}

async function openExportDialog(): Promise<Element> {
  const menu = await openFrameMenu()
  const exportItem = Array.from(menu.querySelectorAll<HTMLElement>('[role="menuitem"]')).find(
    (item) => item.textContent === 'Export…',
  )!
  await act(async () => {
    exportItem.click()
  })
  await actWaitFor(() => expect(document.querySelector('[role="dialog"]')?.contains(document.activeElement)).toBe(true))
  return document.querySelector('[role="dialog"]')!
}

it('offers heatmaps on a connected imported page and removes them on disconnect', async () => {
  const page = { ...frame, html: '<meta name="doop-import-source" content="https%3A%2F%2Fexample.com">' }
  useStore.getState().setCanvas({ id: 'canvas', name: 'Report', frames: [page], createdAt: 0, updatedAt: 0 })
  try {
    setPostHogConnected(true)
    const menu = await openFrameMenu(page)
    expect(menu.textContent).toContain('Show PostHog click heatmap')
    expect(menu.textContent).toContain('Show PostHog rage clicks')
    act(() => setPostHogConnected(false))
    expect(menu.textContent).not.toContain('PostHog')
  } finally {
    act(() => useStore.setState({ canvas: null }))
  }
})

it('keeps Copy image URL in the frame menu, not the export dialog', async () => {
  const menu = await openFrameMenu()
  expect(menu.textContent).toContain('Copy image URL')
  expect(menu.textContent).toContain('Export…')
  expect(menu.textContent).not.toContain('Download PNG')
})

it('hands focus from the frame menu to a persistent export dialog and dismisses with Escape', async () => {
  const dialog = await openExportDialog()

  expect(document.querySelector('[role="menu"]')).toBeNull()
  expect(dialog.textContent).toContain('Export “Poster”')
  expect(dialog.contains(document.activeElement)).toBe(true)
  expect(dialog.textContent).toContain('Download PNG')
  /* the scale picker starts at 2x */
  expect(dialog.textContent).toContain('2x')
  expect(dialog.textContent).toContain('Download SVG')
  expect(dialog.textContent).toContain('Download JPG')
  expect(dialog.textContent).toContain('Download HTML')
  expect(dialog.querySelectorAll('[data-slot="choice-row"]')).toHaveLength(5)
  expect(dialog.textContent).toContain('Download PDF')
  expect(dialog.textContent).not.toContain('Copy image URL')
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    )
  })
  expect(document.querySelector('[role="dialog"]')).toBeNull()
  expect(document.body.style.pointerEvents).not.toBe('none')
})

it('offers the whole selection as one PDF', async () => {
  useStore.setState({
    canvas: {
      id: 'canvas',
      name: 'Test',
      createdAt: 0,
      updatedAt: 0,
      frames: [frame, { ...frame, id: 'other', name: 'Other' }],
    },
    selectedIds: [frame.id, 'other'],
  })
  const dialog = await openExportDialog()
  expect(dialog.textContent).toContain('Download PDF of 2 frames')
  expect(dialog.textContent).toContain('One vector page per frame')
})

it.each(['file', 'send'])('exports and counts the whole selection for a %s destination', async (id) => {
  const other = { ...frame, id: 'other', name: 'Other' }
  useStore.setState({
    canvas: { id: 'canvas', name: 'Test', createdAt: 0, updatedAt: 0, frames: [other, frame] },
    selectedIds: [frame.id, other.id],
  })
  const batch = vi.spyOn(frameExport, 'downloadFrameExports').mockResolvedValue(undefined)
  vi.spyOn(frameExport, 'downloadFrameExport').mockResolvedValue(undefined)
  const send = vi.fn(async () => {})
  vi.mocked(useExportTargets).mockReturnValue([
    {
      id,
      title: 'Destination',
      blurb: '',
      icon: null,
      frameTitle: (count) => `Export ${count} frames`,
      frameHint: '',
      checklist: () => ({ title: '', icon: null, lede: '', action: '' }),
      ...(id === 'file' ? { format: 'png' as const } : { send }),
    },
  ])
  const dialog = await openExportDialog()
  const row = Array.from(dialog.querySelectorAll('button')).find((button) =>
    button.textContent?.includes('Export 2 frames'),
  )!
  await act(async () => row.click())
  if (id === 'file') expect(batch).toHaveBeenCalledWith([other, frame], 'png', 2)
  else expect(send).toHaveBeenCalledWith([other, frame])
  expect(posthog.capture).toHaveBeenLastCalledWith('frames_exported', {
    destination: id,
    frame_count: 2,
    source: 'frame_menu',
    target: 'frame',
  })
  expect(document.querySelector('[role="dialog"]')).toBeNull()
})

it('downloads the frame as an HTML file from the export dialog', async () => {
  frame.html = '<main><h1>Poster</h1></main>'
  const blobs: Blob[] = []
  const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    blobs.push(blob as Blob)
    return 'blob:frame'
  })
  const names: string[] = []
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    names.push(this.download)
  })
  try {
    const dialog = await openExportDialog()
    const row = Array.from(dialog.querySelectorAll<HTMLElement>('button')).find((button) =>
      button.textContent?.includes('Download HTML'),
    )!
    await act(async () => {
      row.click()
    })

    expect(names).toEqual(['Poster.html'])
    expect(blobs[0]!.type).toBe('text/html;charset=utf-8')
    expect(await blobs[0]!.text()).toContain('<h1>Poster</h1>')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
  } finally {
    frame.html = ''
    createObjectURL.mockRestore()
    click.mockRestore()
  }
})
