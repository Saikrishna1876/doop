// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it, vi } from 'vitest'
import type { ClientIntegration } from '../src/integrations'
import { ImportModal } from '../src/components/import/ImportModal'
import { importSources } from '../src/components/importSourceList'
import { api } from '../src/lib/api'
import { storybookApi } from '../src/integrations/storybook/api'
import { MAX_STORYBOOK_COMPONENTS } from '../shared/storybookSource'

vi.mock('../src/integrations/optionalIntegrations', () => ({
  optionalIntegrations: [
    {
      id: 'example',
      name: 'Example',
      isConnected: () => true,
      importPosition: 'file',
      importLink: {
        matches: (url) => url.startsWith('https://files.example/'),
        action: 'canvas.importPage',
        progress: 'Reading document',
        run: async (_id, url) => ({ created: [url] }),
      },
      importSource: (t) => ({ title: t('panels.importTitle'), blurb: 'Example file', icon: null }),
      ImportSection: ({ busy, setBusy, onDone }) => (
        <button
          data-example
          onClick={() => {
            if (busy) {
              setBusy(false)
              onDone(['new-frame'], 0)
            } else setBusy(true)
          }}
        >
          {busy ? 'Finish' : 'Start'}
        </button>
      ),
    },
  ] satisfies ClientIntegration[],
}))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

afterEach(() => {
  vi.restoreAllMocks()
})

it('lists a file reader without requiring an integration settings card', () => {
  const sources = importSources()
  expect(sources.map((source) => source.id)).toEqual(['website', 'storybook', 'example', 'liveapp', 'github'])
  expect(sources.find((source) => source.id === 'example')?.blurb).toBe('Example file')
})

async function withPicker(
  source: string,
  exercise: (close: ReturnType<typeof vi.fn>, done: ReturnType<typeof vi.fn>) => Promise<void>,
) {
  const holder = document.createElement('div')
  document.body.appendChild(holder)
  const root = createRoot(holder)
  const onClose = vi.fn()
  const onDone = vi.fn()
  try {
    await act(async () =>
      root.render(
        <ImportModal
          canvasId="example"
          installPass={null}
          installError={null}
          initialSource={source}
          onClose={onClose}
          onDone={onDone}
          onImporting={vi.fn()}
          onQueued={vi.fn()}
          onConnectAgent={vi.fn()}
        />,
      ),
    )
    await exercise(onClose, onDone)
  } finally {
    act(() => root.unmount())
    holder.remove()
  }
}

it('keeps the picker open during an import and passes the resulting frames to the canvas', async () => {
  await withPicker('example', async (onClose, onDone) => {
    const click = async (selector: string) => {
      await act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
    }
    await click('[data-example]')
    await click('button[aria-label="Close"]')
    expect(onClose).not.toHaveBeenCalled()
    await click('[data-example]')
    expect(onDone).toHaveBeenCalledWith(['new-frame'], 0)
    await click('button[aria-label="Close"]')
    expect(onClose).toHaveBeenCalledOnce()
  })
})

it('routes a recognized link from Website to its reader and skips site discovery', async () => {
  await withPicker('website', async (_onClose, onDone) => {
    await discover('#import-url', 'files.example/document')
    expect(onDone).toHaveBeenCalledWith(['https://files.example/document'], 0)
  })
})

async function discover(selector: string, url: string) {
  const field = document.querySelector<HTMLInputElement>(selector)!
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, url)
    field.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => {
    field.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}

async function shiftRange(boxes: HTMLInputElement[]) {
  await act(async () => boxes[0]!.click())
  await act(async () => {
    boxes[2]!.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true }))
  })
}

it('unchecks a range of discovered pages on shift-click', async () => {
  const siteUrl = 'https://site.example/'
  const pages = ['a', 'b', 'c', 'd'].map((title) => ({ title, url: siteUrl + title }))
  const discovery = vi.spyOn(api, 'discoverSitePages').mockResolvedValue({ siteUrl, pages, truncated: false })
  await withPicker('website', async () => {
    await act(async () => document.querySelector<HTMLInputElement>('[role="dialog"] input[type="checkbox"]')!.click())
    await discover('#import-url', siteUrl)
    expect(discovery).toHaveBeenCalledOnce()
    const boxes = [...document.querySelectorAll<HTMLInputElement>('[aria-label="Pages to import"] input')]
    await shiftRange(boxes)
    expect(boxes.map((box) => box.checked)).toEqual([false, false, false, true])
  })
})

it('selects a Storybook range and stops Select shown at the import limit', async () => {
  const url = 'https://storybook.example/'
  const components = Array.from({ length: MAX_STORYBOOK_COMPONENTS + 1 }, (_, index) => ({
    name: String(index),
    title: 'Card ' + index,
    stories: 1,
  }))
  const sources = vi.spyOn(storybookApi, 'sources').mockResolvedValue({ sources: [] })
  const discovery = vi.spyOn(storybookApi, 'discover').mockResolvedValue({ url, components, source: null })
  await withPicker('storybook', async () => {
    await discover('#storybook-url', url)
    expect(sources).toHaveBeenCalledOnce()
    expect(discovery).toHaveBeenCalledOnce()
    const boxes = [...document.querySelectorAll<HTMLInputElement>('[aria-label="Components to import"] input')]
    const count = () => boxes.filter((box) => box.checked).length
    await shiftRange(boxes)
    expect(count()).toBe(3)
    const select = [...document.querySelectorAll('button')].find((item) => item.textContent === 'Select shown')!
    await act(async () => select.click())
    expect(count()).toBe(MAX_STORYBOOK_COMPONENTS)
    expect(document.body.textContent).toContain('stopped at the limit of ' + MAX_STORYBOOK_COMPONENTS)
  })
})
