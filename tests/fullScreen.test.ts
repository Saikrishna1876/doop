// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  canFullScreen,
  fullScreenActive,
  resetFullScreenForTests,
  setFullScreen,
  useFullScreen,
  watchFullScreen,
} from '../src/lib/fullScreen'

/* the page's Fullscreen API, as a browser keeps it: one element at a time,
   announced by fullscreenchange */
let pageOn = false
const requestFullscreen = vi.fn(() => {
  pageOn = true
  document.dispatchEvent(new Event('fullscreenchange'))
  return Promise.resolve()
})
const exitFullscreen = vi.fn(() => {
  pageOn = false
  document.dispatchEvent(new Event('fullscreenchange'))
  return Promise.resolve()
})
/* the element the last request was made on */
const fullScreenElement = (): unknown => (pageOn ? requestFullscreen.mock.contexts.at(-1) : null)

beforeEach(() => {
  pageOn = false
  Object.defineProperty(document, 'fullscreenElement', { configurable: true, get: fullScreenElement })
  Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: true })
  Object.defineProperty(document, 'exitFullscreen', { configurable: true, value: exitFullscreen })
  Object.defineProperty(Element.prototype, 'requestFullscreen', { configurable: true, value: requestFullscreen })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.clearAllMocks()
  resetFullScreenForTests()
})

function stubShell({ grant = true, fullscreen = false } = {}) {
  let onResized: (() => void) | undefined
  let on = fullscreen
  const win = {
    setFullscreen: vi.fn((next: boolean) => {
      if (!grant) return Promise.reject(new Error('window.set_fullscreen not allowed'))
      on = next
      return Promise.resolve()
    }),
    isFullscreen: vi.fn(() => Promise.resolve(on)),
    onResized: vi.fn((handler: () => void) => {
      onResized = handler
      return Promise.resolve(() => {})
    }),
  }
  vi.stubGlobal('__TAURI__', { window: { getCurrentWindow: () => win } })
  return {
    win,
    /* the system's own way in or out: the macOS menu, the green button */
    systemSets(next: boolean) {
      on = next
      onResized?.()
    },
  }
}

const flush = () => new Promise((resolve) => setTimeout(resolve))

it('puts the whole page full screen in a browser, and takes it out', async () => {
  await setFullScreen(true)
  expect(requestFullscreen).toHaveBeenCalledOnce()
  expect(fullScreenElement()).toBe(document.documentElement)
  await flush()
  expect(useFullScreen.getState().on).toBe(true)
  await setFullScreen(false)
  expect(exitFullscreen).toHaveBeenCalledOnce()
  await flush()
  expect(useFullScreen.getState().on).toBe(false)
})

it('follows the browser leaving full screen by itself (its own Esc)', async () => {
  await watchFullScreen()
  await setFullScreen(true)
  await flush()
  pageOn = false
  document.dispatchEvent(new Event('fullscreenchange'))
  await flush()
  expect(useFullScreen.getState().on).toBe(false)
})

it('puts the shell window full screen where the shell grants it', async () => {
  const { win } = stubShell()
  await setFullScreen(true)
  expect(win.setFullscreen).toHaveBeenCalledWith(true)
  expect(requestFullscreen).not.toHaveBeenCalled()
  expect(useFullScreen.getState().on).toBe(true)
  await setFullScreen(false)
  expect(win.setFullscreen).toHaveBeenLastCalledWith(false)
  expect(useFullScreen.getState().on).toBe(false)
})

it('falls back to the page on a shell from before the grant, and stops asking it', async () => {
  const { win } = stubShell({ grant: false })
  await setFullScreen(true)
  expect(requestFullscreen).toHaveBeenCalledOnce()
  await setFullScreen(false)
  expect(exitFullscreen).toHaveBeenCalledOnce()
  expect(win.setFullscreen).toHaveBeenCalledOnce()
})

it('reads a window already full screen and follows the system menu', async () => {
  const shell = stubShell({ fullscreen: true })
  await watchFullScreen()
  expect(useFullScreen.getState().on).toBe(true)
  shell.systemSets(false)
  await flush()
  expect(useFullScreen.getState().on).toBe(false)
})

it('offers full screen only where there is one to have', () => {
  expect(canFullScreen()).toBe(true)
  Object.defineProperty(document, 'fullscreenEnabled', { configurable: true, value: undefined })
  expect(canFullScreen()).toBe(false)
  stubShell()
  expect(canFullScreen()).toBe(true)
})

it('knows the browser entered before the fullscreenchange event reaches the player', async () => {
  requestFullscreen.mockImplementationOnce(() => {
    pageOn = true
    return Promise.resolve()
  })
  await setFullScreen(true)
  expect(useFullScreen.getState().on).toBe(false)
  expect(fullScreenActive()).toBe(true)
  await setFullScreen(false)
  expect(fullScreenActive()).toBe(false)
})
