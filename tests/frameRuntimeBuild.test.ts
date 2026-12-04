import { describe, expect, it, vi } from 'vitest'
import type { ResolvedConfig } from 'vite'
import { DESKTOP_FRAME_BOOTSTRAP, FRAME_BOOTSTRAP } from '../src/lib/frameRuntime'
import { buildFrameRuntime, frameRuntime } from '../src/frame-runtime/vitePlugin'

/* The frame runtime is TypeScript bundled into one inline script
   (src/frame-runtime/vitePlugin.ts). What every frame's srcdoc relies on:
   one strict IIFE that leaves nothing on the window the design shares, and
   nothing that would end the <script> element it sits in. */
describe('the built frame runtime', () => {
  it('is one strict IIFE that can sit inside a script element', async () => {
    const { code } = await buildFrameRuntime()
    expect(code.startsWith('"use strict";\n(() => {\n')).toBe(true)
    expect(code.trimEnd().endsWith('})();')).toBe(true)
    expect(code).not.toMatch(/<\/script|<!--/i)
  })

  it('lists its sources so the dev server rebuilds it when one changes', async () => {
    const { inputs } = await buildFrameRuntime()
    expect(inputs.some((input) => input.endsWith('src/frame-runtime/main.ts'))).toBe(true)
    expect(inputs.some((input) => input.endsWith('shared/prototype.ts'))).toBe(true)
  })

  it('is what FRAME_BOOTSTRAP inlines, through the vite plugin', async () => {
    const { code } = await buildFrameRuntime()
    expect(FRAME_BOOTSTRAP).toContain(`<script data-v-boot>\n${code}</script>`)
    expect(DESKTOP_FRAME_BOOTSTRAP).toContain(`<script data-v-boot data-v-preview>\n${code}</script>`)
  })

  /* every frame compiles its own copy, so production ships it minified, and
     in one-byte characters: one above U+00FF makes V8 compile it slower */
  it('minified, is still one strict IIFE, far smaller and all one-byte', async () => {
    const readable = await buildFrameRuntime()
    const { code } = await buildFrameRuntime({ minify: true })
    expect(code.startsWith('"use strict";(()=>{')).toBe(true)
    expect(code.trimEnd().endsWith('})();')).toBe(true)
    expect(code).not.toMatch(/<\/script|<!--/i)
    expect(code).not.toMatch(/[\u0100-\uffff]/)
    expect(code.length).toBeLessThan(readable.code.length * 0.7)
  })
})

describe('the frame runtime plugin', () => {
  async function loadRuntime(isProduction: boolean): Promise<string> {
    const plugin = frameRuntime()
    const configResolved = plugin.configResolved as (config: Pick<ResolvedConfig, 'isProduction'>) => void
    const resolveId = plugin.resolveId as (id: string) => string | null
    const load = plugin.load as (this: { addWatchFile(file: string): void }, id: string) => Promise<string>
    configResolved({ isProduction })
    const id = resolveId('virtual:frame-runtime')
    if (!id) throw new Error('the plugin did not resolve its module')
    return load.call({ addWatchFile() {} }, id)
  }

  it('minifies in a production build and stays readable otherwise', async () => {
    const minified = await buildFrameRuntime({ minify: true })
    const readable = await buildFrameRuntime()
    expect(await loadRuntime(true)).toBe(`export default ${JSON.stringify(minified.code)}`)
    expect(await loadRuntime(false)).toBe(`export default ${JSON.stringify(readable.code)}`)
  })
})

it('limits preview drawing without delaying editing, runtime work, or cancellation', async () => {
  const pending = new Map<number, FrameRequestCallback>()
  const timeouts = new Map<number, () => void>()
  let nextId = 0
  const browser = {
    requestAnimationFrame: (callback: FrameRequestCallback) => {
      pending.set(++nextId, callback)
      return nextId
    },
    cancelAnimationFrame: (id: number) => {
      pending.delete(id)
    },
    setTimeout: (callback: () => void) => {
      timeouts.set(++nextId, callback)
      return nextId
    },
    clearTimeout: (id: number) => {
      timeouts.delete(id)
    },
  }
  const refresh = (timestamp: number) => {
    for (const callback of [...timeouts.values()]) callback()
    for (const id of [...pending.keys()]) {
      const callback = pending.get(id)
      pending.delete(id)
      callback?.(timestamp)
    }
  }

  vi.stubGlobal('window', browser)
  try {
    const timers = await import('../src/frame-runtime/timers')
    let editing = false
    timers.limitPreviewAnimation(() => editing)
    const preview = vi.fn()
    const sibling = vi.fn()
    const requeued = vi.fn()
    const cancelled = vi.fn()
    const editor = vi.fn()

    browser.requestAnimationFrame((timestamp) => {
      preview(timestamp)
      browser.requestAnimationFrame(requeued)
    })
    browser.requestAnimationFrame(sibling)
    refresh(0)
    expect(preview.mock.calls).toEqual([[0]])
    expect(sibling.mock.calls).toEqual([[0]])
    refresh(0) // CEF can deliver a new callback on the previous display timestamp.
    expect(requeued).not.toHaveBeenCalled()
    browser.requestAnimationFrame(preview)
    const handle = browser.requestAnimationFrame(cancelled)
    timers.requestAnimationFrame(editor)
    refresh(1000 / 60)
    expect(preview).toHaveBeenCalledTimes(1)
    expect(editor).toHaveBeenCalledTimes(1)

    browser.cancelAnimationFrame(handle)
    refresh(5000 / 60)
    expect(preview).toHaveBeenCalledTimes(2)
    expect(requeued).toHaveBeenCalledTimes(1)
    expect(cancelled).not.toHaveBeenCalled()

    editing = true
    browser.requestAnimationFrame(preview)
    refresh(6000 / 60)
    expect(preview).toHaveBeenCalledTimes(3)

    editing = false
    timers.setActivePreview(true)
    browser.requestAnimationFrame(preview)
    refresh(7000 / 60)
    expect(preview).toHaveBeenCalledTimes(4)

    timers.setActivePreview(false)
    browser.requestAnimationFrame(preview)
    refresh(8000 / 60)
    expect(preview).toHaveBeenCalledTimes(4)
    expect(timeouts.size).toBe(1)
    timers.setActivePreview(true)
    expect(timeouts.size).toBe(0)
    refresh(9000 / 60)
    expect(preview).toHaveBeenCalledTimes(5)
  } finally {
    vi.unstubAllGlobals()
  }
})
