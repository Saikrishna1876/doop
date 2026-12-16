import { describe, expect, it } from 'vitest'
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
