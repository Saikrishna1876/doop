import { describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { canvasFrame } from './canvasPageFixture'

describe.skipIf(!findBrowserPath())('layer hover', () => {
  const pages = pagePerTest()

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
