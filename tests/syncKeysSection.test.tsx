// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SyncKeysSection } from '../src/components/import/SyncKeysSection'
import { Modal } from '../src/components/ui/modal'
import { api } from '../src/lib/api'

vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let button: HTMLButtonElement

beforeEach(async () => {
  vi.useFakeTimers()
  vi.spyOn(api, 'listSyncKeys').mockResolvedValue([
    { id: 'key', name: 'Demo', secret: 'demo', canvasId: 'c', createdAt: 0, lastUsedAt: null, frames: 0 },
  ])
  root = createRoot(document.createElement('div'))
  await act(async () =>
    root.render(
      <Modal onClose={vi.fn()}>
        <SyncKeysSection canvasId="c" onBack={vi.fn()} />
      </Modal>,
    ),
  )
  button = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Copy')!
})

afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

it('keeps the snippet selectable after denial and clears the error on a successful retry', async () => {
  const write = vi
    .spyOn(navigator.clipboard, 'writeText')
    .mockRejectedValueOnce(new DOMException('', 'NotAllowedError'))
  await act(async () => button.click())
  expect(button.textContent).toBe('Failed')
  expect(button.getAttribute('aria-label')).toBe('Could not copy')
  const snippet = document.querySelector('textarea')!
  snippet.focus()
  expect(snippet.value).toContain('/doop-sync.js?key=demo')
  expect(snippet.value.slice(snippet.selectionStart, snippet.selectionEnd)).toBe(snippet.value)

  write.mockResolvedValue()
  await act(async () => button.click())
  expect(write).toHaveBeenLastCalledWith(snippet.value)
  expect(button.hasAttribute('aria-label')).toBe(false)
  expect(button.textContent).toBe('Copied!')
  act(() => {
    vi.advanceTimersByTime(1000)
  })
  await act(async () => button.click())
  act(() => {
    vi.advanceTimersByTime(500)
  })
  expect(button.textContent).toBe('Copied!')
  act(() => {
    vi.advanceTimersByTime(1000)
  })
  expect(button.textContent).toBe('Copy')
})

it('replaces success with a temporary failure when the clipboard is unavailable', async () => {
  vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  await act(async () => button.click())
  act(() => {
    vi.advanceTimersByTime(1000)
  })
  vi.stubGlobal('navigator', {})
  await act(async () => button.click())
  expect(button.textContent).toBe('Failed')
  act(() => {
    vi.advanceTimersByTime(500)
  })
  expect(button.textContent).toBe('Failed')
  act(() => {
    vi.advanceTimersByTime(1000)
  })
  expect(button.textContent).toBe('Copy')
})

it('ignores a late failure after a successful retry', async () => {
  let reject!: (error: Error) => void
  const first = new Promise<void>((_, fail) => {
    reject = fail
  })
  vi.spyOn(navigator.clipboard, 'writeText').mockReturnValueOnce(first).mockResolvedValue()
  await act(async () => button.click())
  await act(async () => button.click())
  await act(async () => reject(new Error('Denied')))
  expect(button.textContent).toBe('Copied!')
})
