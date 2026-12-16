/* Full screen, one switch for the browser and the desktop shell. In the shell
   the window goes full screen (Tauri's setFullscreen, granted by
   `core:window:allow-set-fullscreen` in desktop/src-tauri/capabilities), so the
   macOS menu and the prototype player move the same window. A shell
   from before that grant refuses the call; the page then uses the browser's
   own Fullscreen API, as it does outside the shell. Detected by the call
   succeeding rather than by version, like the other shell capabilities
   (windowFrame.ts).

   The page's full screen is the whole document, not one element: menus and
   tooltips portal to <body>, and an element in full screen shows nothing
   outside itself. A fixed-position screen (the prototype player) covers the
   rest of the page by itself. */

import { create } from 'zustand'

type ShellWindow = {
  setFullscreen: (on: boolean) => Promise<void>
  isFullscreen: () => Promise<boolean>
  onResized: (handler: () => void) => Promise<() => void>
}

type Bridge = {
  __TAURI__?: { window?: { getCurrentWindow?: () => Partial<ShellWindow> } }
}

/** Whether something is full screen: the shell's window or the page. */
export const useFullScreen = create<{ on: boolean }>(() => ({ on: false }))

/** The browser can enter or exit before fullscreenchange reaches the store. */
export function fullScreenActive(): boolean {
  return !!document.fullscreenElement || (!!shellWindow() && useFullScreen.getState().on)
}

/* undefined until the shell has been asked once; false once it refused */
let windowGrant: boolean | undefined
/* the first read, once watching has started */
let watching: Promise<void> | null = null

function shellWindow(): ShellWindow | null {
  const win = (globalThis as Bridge).__TAURI__?.window?.getCurrentWindow?.()
  if (!win?.setFullscreen || !win.isFullscreen || !win.onResized) return null
  return win as ShellWindow
}

/** Whether full screen can be had here: the shell's window, or the page's
 *  API (an iPhone's Safari has none). */
export function canFullScreen(): boolean {
  return shellWindow() !== null || document.fullscreenEnabled === true
}

async function readFullScreen(): Promise<boolean> {
  if (document.fullscreenElement) return true
  const win = shellWindow()
  return win ? win.isFullscreen().catch(() => false) : false
}

function sync(): Promise<void> {
  return readFullScreen()
    .then((on) => useFullScreen.setState({ on }))
    .catch(console.error)
}

/** Keep `useFullScreen` in step with full screen however it comes and goes:
 *  the browser's own Esc, the macOS menu. Idempotent; settles once the
 *  first read has landed. */
export function watchFullScreen(): Promise<void> {
  if (watching) return watching
  document.addEventListener('fullscreenchange', onChange)
  /* entering and leaving full screen resize the window */
  shellWindow()?.onResized(onChange).catch(console.error)
  watching = sync()
  return watching
}

function onChange() {
  void sync()
}

async function setWindowFullScreen(on: boolean): Promise<boolean> {
  const win = windowGrant === false ? null : shellWindow()
  if (!win) return false
  try {
    await win.setFullscreen(on)
  } catch {
    /* a shell without the grant: the page's own full screen stands in */
    windowGrant = false
    return false
  }
  windowGrant = true
  useFullScreen.setState({ on })
  return true
}

/** Turn full screen on or off. Called from a key or a click: the page's
 *  Fullscreen API asks for the user's gesture, which outlasts the shell's
 *  answer by seconds. */
export async function setFullScreen(on: boolean): Promise<void> {
  /* the first read lands before this switch, never over it */
  await watchFullScreen()
  if (!on && document.fullscreenElement) {
    await document.exitFullscreen()
    return
  }
  if (await setWindowFullScreen(on)) return
  if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen()
}

/** Forget what the shell answered (tests). */
export function resetFullScreenForTests() {
  windowGrant = undefined
  watching = null
  document.removeEventListener('fullscreenchange', onChange)
  useFullScreen.setState({ on: false })
}
