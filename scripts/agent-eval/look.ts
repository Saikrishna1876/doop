/* Score the pixels Chromium actually paints. A computed color can be transparent, covered,
   clipped, or on a border with no width. */
import { createHash } from 'node:crypto'
import sharp from 'sharp'
import type { Page } from 'puppeteer-core'
import { DOOP_ATTR } from '../../shared/doopAttrs.ts'
import type { FrameState } from './canvas.ts'

interface Appearance {
  id: string | null
  x: number
  y: number
  width: number
  height: number
  red: boolean
  paint: string
}

const reddish = (pixels: Buffer, offset: number) =>
  pixels[offset]! > 150 && pixels[offset + 1]! < 110 && pixels[offset + 2]! < 110

export type Look = (screen: FrameState, componentId: string) => Promise<Appearance[]>

/** A Look that renders each screen in a page `newPage` opens, closed once read. */
export function lookIn(newPage: () => Promise<Page>): Look {
  return async (screen, componentId) => {
    const { width, height } = JSON.parse(screen.box) as { width?: number; height?: number }
    const page = await newPage()
    try {
      await page.setViewport({ width: width ?? 1280, height: height ?? 800 })
      await page.setContent(screen.composed, { waitUntil: 'load', timeout: 20_000 })
      const snapshot = async () =>
        sharp(await page.screenshot())
          .removeAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true })
      const { data, info } = await snapshot()
      const boxes = await page.evaluate(
        (instanceAttr, idAttr, component) =>
          Array.from(document.querySelectorAll<HTMLElement>(`[${instanceAttr}]`)).flatMap((el) => {
            if (el.getAttribute(instanceAttr) !== component) return []
            if (!el.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return []
            const { x, y, width, height } = el.getBoundingClientRect()
            // Hide the copies without reflowing anything, so the second image shows what was behind them.
            el.style.setProperty('transition', 'none', 'important')
            el.style.setProperty('opacity', '0', 'important')
            return [{ id: el.getAttribute(idAttr), x, y, width, height }]
          }),
        DOOP_ATTR.instance,
        DOOP_ATTR.id,
        componentId,
      )
      const { data: behind } = await snapshot()
      const found: Appearance[] = []
      for (const { id, x, y, width: w, height: h } of boxes) {
        const left = Math.max(0, Math.round(x))
        const top = Math.max(0, Math.round(y))
        const right = Math.min(info.width, Math.round(x + w))
        const bottom = Math.min(info.height, Math.round(y + h))
        if (right <= left || bottom <= top || w <= 0 || h <= 0) continue
        const hash = createHash('sha256')
        let red = false
        for (let row = top; row < bottom; row++) {
          const start = (info.width * row + left) * 3
          const pixels = data.subarray(start, start + (right - left) * 3)
          hash.update(pixels)
          // Subpixel font smoothing gives even white text isolated red fringes.
          let consecutive = 0
          for (let i = 0; !red && i < pixels.length; i += 3) {
            // Ignore the background at rounded corners, and any red covering the button.
            consecutive = reddish(pixels, i) && !reddish(behind, start + i) ? consecutive + 1 : 0
            red = consecutive >= 3
          }
        }
        found.push({ id, x, y, width: w, height: h, red, paint: hash.digest('hex') })
      }
      return found
    } finally {
      await page.close()
    }
  }
}
