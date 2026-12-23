import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, frameBarrier, pagePerTest } from './browser'
import { canvasFrame, openCanvasPage } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('layer hover', () => {
  const pages = pagePerTest()

  async function hoverPage(tags: string[]) {
    const page = await pages.open()
    await page.setViewport({ width: 1400, height: 900 })
    const frames = tags.map((tag, i) => ({
      ...canvasFrame({ id: tag, name: tag, x: i * 420, y: 0, width: 400, height: 500 }),
      html: `<body style="margin:0;display:flex;height:100vh"><${tag} style="flex:1">A</${tag}><aside style="flex:1">B</aside></body>`,
    }))
    await openCanvasPage(page, frames)
    for (const tag of tags) await frameBarrier(page, `iframe[title="${tag}"]`)
    const tag = () => page.evaluate(() => document.querySelector('[data-hover-outline]')?.textContent ?? null)
    return { page, tag }
  }

  it('keeps the same target during a pan and picks the new one only when the camera stops', async () => {
    const { page, tag } = await hoverPage(['article'])
    const { x, y, step } = await page.$eval('[data-frame-surface]', (el) => {
      const r = el.getBoundingClientRect()
      return { x: r.x + r.width * 0.3, y: r.y + r.height / 2, step: r.width * 0.1 }
    })
    await page.mouse.move(x, y)
    await expect.poll(tag).toBe('article')
    const seen = await page.evaluate(async (step) => {
      const stage = document.querySelector('.stage')!
      async function pan(deltaX: number) {
        stage.dispatchEvent(new WheelEvent('wheel', { deltaX }))
        await new Promise(requestAnimationFrame)
      }
      await pan(step)
      const same = document.querySelector('[data-hover-outline]')?.textContent
      await pan(2 * step)
      const tags = new Set<string | null>()
      const start = performance.now()
      while (performance.now() - start < 300) {
        await pan(0.1)
        tags.add(document.querySelector('[data-hover-outline]')?.textContent ?? null)
      }
      return { same, tags: [...tags] }
    }, step)
    expect(seen.same).toBe('article')
    expect(seen.tags).toContain(null)
    expect(seen.tags).not.toContain('aside')
    await expect.poll(tag).toBe('aside')
  })

  it('keeps the outline when a space drag moves the pointer together with the canvas', async () => {
    const { page, tag } = await hoverPage(['article'])
    await page.mouse.move(630, 450)
    await expect.poll(tag).toBe('article')
    await page.keyboard.down('Space')
    await page.mouse.down()
    await page.mouse.move(820, 500, { steps: 6 })
    expect(await tag()).toBe('article')
    await page.mouse.up()
    await page.keyboard.up('Space')
    expect(await tag()).toBe('article')
  })

  it('finds a different frame that pans under a stationary pointer', async () => {
    const { page, tag } = await hoverPage(['article', 'main'])
    const first = await page.$eval('[data-frame-surface]', (el) => el.getBoundingClientRect().toJSON())
    await page.mouse.move(first.x + first.width / 4, first.y + first.height / 2)
    await expect.poll(tag).toBe('article')
    await page.mouse.wheel({ deltaX: first.width * 1.05 })
    await expect.poll(tag).toBe('main')
  })

  it('ignores the previous row’s locate reply when it arrives after the new one', async () => {
    const page = await pages.open()
    await page.goto(fixtureUrl('elementPanel.html'))
    await page.waitForFunction(() => !!window.elementPanelHarness)
    const frame = canvasFrame({ id: 'f', name: 'Hover', x: 40, y: 60, width: 600, height: 500 })
    frame.html =
      '<body style="margin:0"><div id="a" style="height:var(--spacing-row,40px)">A</div><div id="b" style="height:60px">B</div></body>'
    await page.evaluate((frame) => window.elementPanelHarness.seed(frame), frame)
    const doc = await (await page.waitForSelector('iframe'))!.contentFrame()
    await doc.waitForSelector('#b')
    await page.evaluate(() => {
      function hold(event: MessageEvent) {
        if (event.data?.type !== 'doop:locate-result' || event.data.selector !== '#a') return
        event.stopImmediatePropagation()
        window.removeEventListener('message', hold, true)
        window.addEventListener(
          'release-locate',
          () =>
            window.dispatchEvent(
              new MessageEvent('message', {
                source: event.source,
                data: event.data,
                origin: event.origin,
              }),
            ),
          { once: true },
        )
        window.commentPositionStore.getState().setHoveredLayer({ frameId: 'f', selector: '#b' })
      }
      window.addEventListener('message', hold, true)
      window.commentPositionStore.getState().setHoveredLayer({ frameId: 'f', selector: '#a' })
    })
    await page.waitForSelector('[data-hover-outline]')
    const top = () => page.$eval('[data-hover-outline]', (el) => (el as HTMLElement).style.top)
    expect(await top()).toBe('40px')
    await page.evaluate(async () => {
      window.dispatchEvent(new Event('release-locate'))
      await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
    })
    expect(await top()).toBe('40px')

    /* A shared style can move the same row without changing its selector or the frame HTML. */
    await page.evaluate(() =>
      window.commentPositionStore.getState().setTokensLocal(
        [
          {
            name: '--spacing-row',
            type: 'spacing',
            value: '80px',
            order: 0,
            updatedAt: 1,
            updatedBy: 'Peer',
          },
        ],
        [],
      ),
    )
    await expect.poll(top).toBe('80px')
  })
})
