// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('../src/lib/navigate', () => ({ navigate: vi.fn() }))
vi.mock('../src/lib/auth', () => ({ authClient: {} }))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: vi.fn() } }))
vi.mock('../src/lib/shell', async (load) => ({ ...(await load<object>()), isDesktopShell: () => true }))
vi.mock('../src/lib/api', async (load) => {
  const real = await load<typeof import('../src/lib/api')>()
  return { ...real, api: { ...real.api, createCanvas: vi.fn(async () => ({ id: 'made', name: 'Untitled canvas' })) } }
})

const { claimNewCanvas, initDesktopShell, newCanvasFromShortcut, setTabsUser, useTabs } =
  await import('../src/lib/desktop')
const { ACTIONS, NEW_CANVAS_SHORTCUT, actionById, dispatchActionKey, setActionHost } =
  await import('../src/lib/actions/registry')
const { matchesChord } = await import('../src/lib/actions/chords')
const { api } = await import('../src/lib/api')
const { navigate } = await import('../src/lib/navigate')
type ActionHost = import('../src/lib/actions/registry').ActionHost

const keyN = (extra: Partial<KeyboardEvent> = {}) => ({
  key: 'n',
  code: 'KeyN',
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...extra,
})

/* the shell drops its guard a few microtasks after the canvas is made */
const settled = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  setTabsUser('me')
})

afterEach(async () => {
  await settled()
  setActionHost(null)
  setTabsUser(null)
  /* the strip keeps each account's tabs: the next test starts with none */
  localStorage.clear()
  vi.clearAllMocks()
})

it('is ⌘N on a Mac and Ctrl+N elsewhere, with no other modifier', () => {
  expect(matchesChord(keyN({ metaKey: true }), NEW_CANVAS_SHORTCUT, true)).toBe(true)
  expect(matchesChord(keyN({ ctrlKey: true }), NEW_CANVAS_SHORTCUT, false)).toBe(true)
  /* ⌃N is "next line" in a Mac's text fields */
  expect(matchesChord(keyN({ ctrlKey: true }), NEW_CANVAS_SHORTCUT, true)).toBe(false)
  expect(matchesChord(keyN({ metaKey: true, shiftKey: true }), NEW_CANVAS_SHORTCUT, true)).toBe(false)
  expect(matchesChord(keyN(), NEW_CANVAS_SHORTCUT, true)).toBe(false)
})

it('shows the chord on File → New canvas, but leaves the key to the shell', () => {
  expect(actionById('new-canvas').keys).toEqual([NEW_CANVAS_SHORTCUT])
  const newCanvas = vi.fn()
  setActionHost({ guest: false, newCanvas } as unknown as ActionHost)
  const event = { ...keyN({ metaKey: true, ctrlKey: true }), repeat: false, preventDefault: vi.fn() }
  for (const mac of [true, false]) {
    expect(dispatchActionKey({ ...event, ctrlKey: !mac }, false, mac)).toBe(false)
  }
  expect(newCanvas).not.toHaveBeenCalled()
  /* and no other command sits on the chord */
  const takers = ACTIONS.filter((a) => a.keys?.some((chord) => matchesChord(keyN({ metaKey: true }), chord, true)))
  expect(takers.map((a) => a.id)).toEqual(['new-canvas'])
})

it('hands the key to the page that claimed it, until that page lets go', async () => {
  const claimed = vi.fn()
  const release = claimNewCanvas(claimed)
  newCanvasFromShortcut()
  await settled()
  expect(claimed).toHaveBeenCalledOnce()
  expect(api.createCanvas).not.toHaveBeenCalled()

  /* a page that left after another claimed does not take the claim with it */
  const next = vi.fn()
  const releaseNext = claimNewCanvas(next)
  release()
  newCanvasFromShortcut()
  await settled()
  expect(next).toHaveBeenCalledOnce()

  releaseNext()
  newCanvasFromShortcut()
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/c/made'))
  expect(claimed).toHaveBeenCalledOnce()
  expect(next).toHaveBeenCalledOnce()
})

it('opens a canvas of the account’s own in a tab where no page claims the key', async () => {
  newCanvasFromShortcut()
  await vi.waitFor(() => expect(navigate).toHaveBeenCalledWith('/c/made'))
  expect(api.createCanvas).toHaveBeenCalledWith('Untitled canvas')
  expect(useTabs.getState().tabs).toEqual([{ id: 'made', name: 'Untitled canvas' }])
})

it('does nothing while signed out and no page claims the key', async () => {
  setTabsUser(null)
  newCanvasFromShortcut()
  await settled()
  expect(api.createCanvas).not.toHaveBeenCalled()
})

it('makes one canvas for a key pressed again before the first is made', async () => {
  let made = () => {}
  const claimed = vi.fn(() => new Promise<void>((resolve) => (made = resolve)))
  const release = claimNewCanvas(claimed)
  newCanvasFromShortcut()
  newCanvasFromShortcut()
  expect(claimed).toHaveBeenCalledOnce()
  made()
  await settled()
  newCanvasFromShortcut()
  expect(claimed).toHaveBeenCalledTimes(2)
  made()
  await settled()
  release()
})

it('takes the key again after a canvas that could not be made', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  const claimed = vi.fn(() => {
    throw new Error('offline')
  })
  const release = claimNewCanvas(claimed)
  newCanvasFromShortcut()
  await settled()
  newCanvasFromShortcut()
  await settled()
  expect(claimed).toHaveBeenCalledTimes(2)
  expect(logged).toHaveBeenCalledTimes(2)
  logged.mockRestore()
  release()
})

it('hears the key from a field that stops its own keys, but not its auto-repeat', () => {
  const listener = vi.spyOn(document, 'addEventListener')
  const claimed = vi.fn()
  const release = claimNewCanvas(claimed)
  try {
    initDesktopShell()
    const field = document.createElement('input')
    field.addEventListener('keydown', (e) => e.stopPropagation())
    document.body.append(field)
    const ctrl = !/mac/i.test(navigator.platform)
    const press = (repeat: boolean) => {
      const event = new KeyboardEvent('keydown', {
        key: 'n',
        code: 'KeyN',
        metaKey: !ctrl,
        ctrlKey: ctrl,
        repeat,
        bubbles: true,
        cancelable: true,
      })
      field.dispatchEvent(event)
      return event
    }
    expect(press(true).defaultPrevented).toBe(true)
    expect(claimed).not.toHaveBeenCalled()
    expect(press(false).defaultPrevented).toBe(true)
    expect(claimed).toHaveBeenCalledOnce()
    field.remove()
  } finally {
    release()
    for (const [name, handler, options] of listener.mock.calls) document.removeEventListener(name, handler, options)
    listener.mockRestore()
  }
})
