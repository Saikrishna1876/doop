import { afterAll, beforeEach, describe, expect, it } from 'vitest'
import type { Page } from 'puppeteer-core'
import { findBrowserPath } from '../server/screenshot'
import { fixtureUrl, pagePerTest } from './browser'
import { MAX_ZOOM } from '../src/lib/layoutZoom'
import type { ElementComment, Frame } from '../shared/types'

/* A frame far off screen is parked (useParkedFrames): its iframe waits outside the world the camera moves, laid out
   at its own size, and comes back as it was, never reloaded. */

const frame = (id: string, x: number, pageId = 'first'): Frame => ({
  id,
  canvasId: 'c',
  pageId,
  name: id,
  x,
  y: 0,
  width: 600,
  height: 400,
  /* the script measures the page once, as a chart sizing itself from its box would */
  html: `<body style="margin:0"><div data-doop-id="aaaaaa" style="position:absolute;left:100px;top:50px;width:200px;height:100px">Target</div><output></output><script>document.querySelector('output').textContent = String(document.body.clientWidth)</script></body>`,
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'Tester',
})

/* where the far frame's pin is saved: on its element, which the frame measures at (100, 50) */
const COMMENT: ElementComment = {
  id: 'pin',
  canvasId: 'c',
  frameId: 'far',
  elementId: 'aaaaaa',
  snippet: '',
  text: 'Here',
  from: 'Tester',
  at: 0,
  x: 145,
  y: 87,
  elementOrigin: { x: 100, y: 50 },
}

const PAGES = [
  { id: 'first', name: 'Main' },
  { id: 'second', name: 'Other' },
]

describe.skipIf(!findBrowserPath())('frames far off screen', { timeout: 30_000 }, () => {
  const pages = pagePerTest()
  let page: Page
  const errors: string[] = []

  /* the room's canvas, as it arrives and as it changes */
  const seed = (frames: Frame[]) =>
    page.evaluate(
      (frames, pages) => {
        window.rulersHarness.seed({ id: 'c', name: 'Far', frames, pages, createdAt: 0, updatedAt: 0 })
      },
      frames,
      PAGES,
    )

  async function open(beforeLoad?: () => void) {
    page = await pages.open()
    page.setDefaultTimeout(10_000)
    page.on('pageerror', (err) => errors.push(String(err)))
    if (beforeLoad) await page.evaluateOnNewDocument(beforeLoad)
    await page.setViewport({ width: 1200, height: 800 })
    await page.goto(fixtureUrl('rulers.html'))
    await page.waitForFunction(() => !!window.rulersHarness)
    await seed([frame('near', 0)])
    await page.evaluate((comment) => window.rulersHarness.comments([comment]), COMMENT)
    await page.waitForSelector('iframe[title="near"]')
    await page.evaluate(() => window.rulersHarness.viewport({ x: 40, y: 40, zoom: 1 }))
    /* the stage is 1200 wide: `far` arrives more than two stages to the right, parked before it is ever placed */
    await seed([frame('near', 0), frame('far', 4000)])
    await page.waitForSelector('iframe[title="far"]')
  }

  beforeEach(async () => {
    await open()
  })

  afterAll(() => {
    expect(errors).toEqual([])
  })

  /** whether the frame's iframe is out of its box, in the park */
  const parked = (id: string) =>
    page.evaluate((id) => {
      const iframe = document.querySelector(`iframe[title="${id}"]`)
      if (!iframe) throw new Error(`no iframe for ${id}`)
      return !document.querySelector(`[data-frame-home="${id}"]`)!.contains(iframe)
    }, id)
  /** whether the frame's box, on the canvas, is drawn */
  const boxShown = (id: string) =>
    page.$eval(
      `[data-frame-home="${id}"]`,
      (home) => getComputedStyle(home.closest('[data-frame-box]')!).display !== 'none',
    )
  const doc = async (id: string) => (await (await page.$(`iframe[title="${id}"]`))!.contentFrame())!
  const output = async (id: string) => (await doc(id)).$eval('output', (el) => el.textContent)
  const pin = () =>
    page.$eval('[title="Tester: Here"]', (el) => {
      const style = (el as HTMLElement).style
      return { x: parseFloat(style.left), y: parseFloat(style.top) }
    })

  it('changes only visible densities and catches up when panning at the same zoom', async () => {
    const density = async (id: string) => (await doc(id)).evaluate(() => devicePixelRatio)
    await page.evaluate(() => window.rulersHarness.viewport({ x: 40, y: 40, zoom: 1.25 }))
    await expect.poll(() => density('near')).toBe(2)
    expect(await density('far')).toBe(1)
    expect(await page.$('[data-doop-park] iframe[title="far"]')).toBeTruthy()
    await page.evaluate(() => window.rulersHarness.viewport({ x: -4960, y: 40, zoom: 1.25 }))
    await expect.poll(() => density('far')).toBe(2)
    expect(await parked('near')).toBe(true)
    await page.evaluate(() => window.rulersHarness.viewport({ x: -3900, y: 40, zoom: 1 }))
    await expect.poll(() => density('far')).toBe(1)
    expect(await density('near')).toBe(2)
  })

  it('sharpens at the zoom limit even while wheel events keep arriving', async () => {
    const near = await doc('near')
    await near.waitForSelector('[data-doop-id="aaaaaa"]')
    // Keep the text at (100, 50) on screen as we hit the limit.
    await page.evaluate(
      (zoom) => window.rulersHarness.viewport({ x: 100 - 100 * zoom, y: 80 - 50 * zoom, zoom }),
      MAX_ZOOM,
    )
    await page.waitForFunction(
      (zoom) => {
        document
          .querySelector('.stage')!
          .dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, deltaY: -40, clientX: 100, clientY: 120 }))
        return Number(document.querySelector<HTMLIFrameElement>('iframe[title="near"]')!.style.zoom) === zoom
      },
      { timeout: 3000 },
      MAX_ZOOM,
    )
    await near.waitForFunction((zoom) => devicePixelRatio === zoom, {}, MAX_ZOOM)
    expect(await near.evaluate(() => [innerWidth, innerHeight])).toEqual([600, 400])
    expect(await parked('far')).toBe(true)
  })

  it('parks a far frame laid out at its size, and brings it back with the same document', async () => {
    expect(await parked('near')).toBe(false)
    expect(await parked('far')).toBe(true)
    expect(await boxShown('far')).toBe(false)
    /* laid out while parked: its script measured the page, and its pin is on its element */
    await expect.poll(() => output('far')).toBe('600')
    await expect.poll(pin).toEqual({ x: 145, y: 87 })
    /* a document loaded again would fire its iframe's load event */
    await page.evaluate(() => {
      const win = window as unknown as { farLoads: number }
      win.farLoads = 0
      document.querySelector('iframe[title="far"]')!.addEventListener('load', () => (win.farLoads += 1))
    })

    /* onto `far`, which puts `near` more than a stage off to the left */
    await page.evaluate(() => window.rulersHarness.viewport({ x: -3900, y: 40, zoom: 1 }))
    expect(await parked('far')).toBe(false)
    expect(await boxShown('far')).toBe(true)
    expect(await parked('near')).toBe(true)
    expect(await pin()).toEqual({ x: 145, y: 87 })
    expect(await output('far')).toBe('600')
    expect(await page.evaluate(() => (window as unknown as { farLoads: number }).farLoads)).toBe(0)
  })

  it('brings frames on screen back at once, and the others a few at a time, nearest first', async () => {
    /* `mid`, and two columns of four frames to its right, all parked from where the camera is */
    const grid = [0, 1].flatMap((col) =>
      [0, 1, 2, 3].map((row) => ({ ...frame(`g${col}${row}`, 4000 + col * 650), y: row * 450 })),
    )
    await seed([frame('near', 0), frame('mid', 2800), ...grid])
    await page.waitForSelector('iframe[title="g13"]')
    expect(await parked('mid')).toBe(true)
    /* one step puts `mid` on the 1200 x 760 stage and the columns within a stage to its right, at screen x 1250 and
       1900 */
    const backNow = await page.evaluate(() => {
      window.rulersHarness.viewport({ x: -2750, y: 40, zoom: 1 })
      return [...document.querySelectorAll<HTMLElement>('[data-frame-home]')]
        .filter((home) => home.querySelector('iframe'))
        .map((home) => home.dataset.frameHome ?? '')
        .sort((a, b) => a.localeCompare(b))
    })
    /* `mid` at once; of the eight off screen, the six nearest the middle of the stage */
    expect(backNow).toEqual(['g00', 'g01', 'g02', 'g03', 'g10', 'g11', 'mid'])
    /* the rest on the next animation frames */
    await expect.poll(() => parked('g13')).toBe(false)
    expect(await parked('g12')).toBe(false)
  })

  it("keeps an open comment thread on its pin while the pin's frame is parked", async () => {
    await page.evaluate(() => window.rulersHarness.viewport({ x: -3900, y: 40, zoom: 1 }))
    await page.click('[title="Tester: Here"]')
    const anchor = () =>
      page.$eval('[data-comment-thread-anchor]', (el) => ({
        x: parseFloat((el as HTMLElement).style.left),
        y: parseFloat((el as HTMLElement).style.top),
      }))
    await page.waitForSelector('[data-comment-thread-anchor]')
    /* the pin pops in, lifted a few px meanwhile; the thread is placed again once it lands */
    await page.$eval('[title="Tester: Here"]', (pin) => Promise.all(pin.getAnimations().map((a) => a.finished)))
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(r)))
    const before = await anchor()
    /* away: `far` parks, and the thread follows the camera, 3940px to the right */
    await page.evaluate(() => window.rulersHarness.viewport({ x: 40, y: 40, zoom: 1 }))
    expect(await parked('far')).toBe(true)
    /* any canvas change measures the pin again: one with no box must not move the thread */
    await seed([{ ...frame('near', 0), name: 'renamed', updatedAt: 1 }, frame('far', 4000)])
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
    expect(await anchor()).toEqual({ x: before.x + 3940, y: before.y })
    /* back: measured again on the pin */
    await page.evaluate(() => window.rulersHarness.viewport({ x: -3900, y: 40, zoom: 1 }))
    await expect.poll(anchor).toEqual(before)
  })

  it('shows an edit to a parked frame at once, laid out', async () => {
    const edited = {
      ...frame('far', 4000),
      html: `<body style="margin:0"><output></output><script>document.querySelector('output').textContent = 'edited ' + document.body.clientWidth</script></body>`,
      updatedAt: 1,
    }
    await seed([frame('near', 0), edited])
    await expect.poll(() => output('far')).toBe('edited 600')
    expect(await parked('far')).toBe(true)
  })

  it('shows every version of a stream into a parked frame, ending on the last', async () => {
    const version = (n: number) => ({
      ...frame('far', 4000),
      html: `<body style="margin:0"><output>v${n}</output></body>`,
      updatedAt: n,
    })
    for (let n = 1; n <= 4; n++) {
      await seed([frame('near', 0), version(n)])
      await expect.poll(() => output('far')).toBe(`v${n}`)
    }
    expect(await parked('far')).toBe(true)
  })

  it('answers a layer picked in a parked frame from its document', async () => {
    await page.evaluate(() => window.rulersHarness.pick('far', '[data-doop-id="aaaaaa"]'))
    await expect
      .poll(() => page.evaluate(() => window.rulersHarness.picked()))
      .toEqual({ frameId: 'far', selector: 'body:nth-of-type(1) > div:nth-of-type(1)' })
  })

  it('removes a parked frame that is deleted, and keeps no iframe of it', async () => {
    await seed([frame('near', 0)])
    await page.waitForFunction(() => !document.querySelector('iframe[title="far"]'))
    expect(await page.$$eval('iframe', (frames) => frames.length)).toBe(1)
  })

  it("drops the parked frames of the page left, and parks the next page's far frames", async () => {
    await seed([frame('near', 0), frame('far', 4000), frame('there', 0, 'second'), frame('away', 4000, 'second')])
    await page.evaluate(() => window.rulersHarness.page('second'))
    await page.waitForSelector('iframe[title="away"]')
    await page.evaluate(() => window.rulersHarness.viewport({ x: 40, y: 40, zoom: 1 }))
    expect(await page.$$eval('iframe', (frames) => frames.map((f) => f.title).sort())).toEqual(['away', 'there'])
    expect(await parked('there')).toBe(false)
    expect(await parked('away')).toBe(true)
  })

  it('keeps Tab out of parked frames', async () => {
    /* every stop of the Tab order, from the top of the page round to it again */
    const stops: (string | null)[] = []
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    for (let i = 0; i < 12; i++) {
      await page.keyboard.press('Tab')
      stops.push(await page.evaluate(() => document.activeElement?.getAttribute('title') ?? null))
    }
    expect(stops).toContain('near')
    expect(stops).not.toContain('far')
  })

  it('sharpens a frame revealed by a resize even without moveBefore', async () => {
    await open(() => {
      delete (Element.prototype as { moveBefore?: unknown }).moveBefore
    })
    await seed([frame('near', 0), frame('far', 700)])
    const camera = { x: 40, y: 40, zoom: 2 }
    await page.evaluate((vp) => window.rulersHarness.viewport(vp), camera)
    const density = async (id: string) => (await doc(id)).evaluate(() => devicePixelRatio)
    await expect.poll(() => density('near')).toBe(2)
    expect(await density('far')).toBe(1)

    // The second frame starts at x = 1440. Only the viewport width changes.
    await page.setViewport({ width: 1600, height: 800 })
    await expect.poll(() => density('far')).toBe(2)
    expect(await page.evaluate(() => window.rulersHarness.state().viewport)).toEqual(camera)
  })

  it('parks nothing where the browser cannot move a frame without reloading it', async () => {
    await open(() => {
      delete (Element.prototype as { moveBefore?: unknown }).moveBefore
    })
    expect(await parked('far')).toBe(false)
    expect(await boxShown('far')).toBe(true)
  })
})
