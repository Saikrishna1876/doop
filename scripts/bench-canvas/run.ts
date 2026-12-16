/* One run: one canvas opened in a fresh browser context on one build's server, the gestures played in order, and
   what the page did during each. The screen is recorded throughout (but during idle), for blank.ts. */
import { execFileSync } from 'node:child_process'
import type { Browser, CDPSession, Page } from 'puppeteer-core'
import { drag, epochNow, openPage, press, wheel, zoom, type Probe } from './browser.ts'
import type { SeededCanvas } from './seed.ts'

/** The gestures, in the order a run plays them. `camera` ones move the camera, so their camera lag is measured;
 *  `from` is the zoom one starts at, which the gesture before it leaves (and which is set up, unmeasured, when a
 *  run plays it without that one). */
export const GESTURES = {
  drag: { camera: false, label: 'drag a frame' },
  zoomOut: { camera: true, label: 'zoom out to 10%' },
  panFar: { camera: true, label: 'pan at 10%', from: 0.1 },
  zoomIn: { camera: true, label: 'zoom in to 100%', from: 0.1 },
  panNear: { camera: true, label: 'pan at 100%', from: 1 },
  fit: { camera: true, label: 'zoom to fit (⇧1)', from: 1 },
  pages: { camera: false, label: 'switch page and back' },
} as const
export type Gesture = keyof typeof GESTURES

const SETTLE_MS = 1500
const IDLE_MS = 5000
const OPEN_CAP_MS = 30_000

export interface Window {
  start: number
  /** the last input sent */
  inputEnd: number
  end: number
}

export interface Shot {
  t: number
  jpeg: Buffer
}

export interface RunData {
  windows: Partial<Record<Gesture | 'open' | 'idle', Window>>
  probe: Probe
  shots: Shot[]
  /** stage rect and the cells of it the editor's chrome covers, per window */
  masks: Partial<Record<Gesture | 'open', Mask>>
  /** every frame document in, from navigation; null when the cap ran out first */
  docsMs: number | null
  /** the page switch: every frame document of the next page in, from the key press */
  pageDocsMs: number | null
  idleCpuPct: number | null
  memoryMB: number | null
  /** the page's width in CSS px: the recording's scale */
  viewportWidth: number
}

export interface Mask {
  left: number
  top: number
  width: number
  height: number
  step: number
  cols: number
  covered: number[]
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function stageCenter(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const r = document.querySelector('.world')!.parentElement!.getBoundingClientRect()
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) }
  })
}

async function currentScale(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __bench: Probe }).__bench.camera.at(-1)?.scale ?? 1)
}

/** Which cells of the stage show something other than the canvas (panels, menus, toolbars). */
async function chromeMask(page: Page): Promise<Mask> {
  return page.evaluate(() => {
    const world = document.querySelector('.world')!
    const stage = world.parentElement!
    const r = stage.getBoundingClientRect()
    const step = 24
    const cols = Math.ceil(r.width / step)
    const rows = Math.ceil(r.height / step)
    const covered: number[] = []
    for (let j = 0; j < rows; j++)
      for (let i = 0; i < cols; i++) {
        const el = document.elementFromPoint(r.left + i * step + step / 2, r.top + j * step + step / 2)
        if (!el || !(el === stage || world.contains(el))) covered.push(j * cols + i)
      }
    return { left: r.left, top: r.top, width: r.width, height: r.height, step, cols, covered }
  })
}

/** Wait until every frame document mounted has said it is ready (doop:frame-updated), with no new one for a
 *  second, and return when the last one was; null when `capMs` ran out first. */
async function waitDocs(page: Page, since: number, capMs: number): Promise<number | null> {
  const deadline = Date.now() + capMs
  let stableSince = Date.now()
  let lastCount = -1
  while (Date.now() < deadline) {
    const s = await page.evaluate(() => {
      const probe = (window as unknown as { __bench: { updated: Map<unknown, number> } }).__bench
      const frames = [...document.querySelectorAll('.world iframe')] as HTMLIFrameElement[]
      const times = frames.map((f) => (f.contentWindow ? probe.updated.get(f.contentWindow) : undefined))
      return {
        count: frames.length,
        ready: times.filter((t) => t !== undefined).length,
        last: Math.max(0, ...times.map((t) => t ?? 0)),
      }
    })
    /* the second counts from the last frame to mount, ready or not: one that mounted unready and is ready at the
       next look has not been there a second */
    if (s.count !== lastCount) stableSince = Date.now()
    lastCount = s.count
    if (s.count && s.ready === s.count && Date.now() - stableSince >= 1000) return s.last - since
    await sleep(200)
  }
  return null
}

/** The CPU time of each of Chrome's processes so far, in seconds, by process id. */
async function chromeCpu(browserCdp: CDPSession): Promise<Map<number, number>> {
  const { processInfo } = (await browserCdp.send('SystemInfo.getProcessInfo')) as {
    processInfo: { id: number; cpuTime: number }[]
  }
  return new Map(processInfo.map((p) => [p.id, p.cpuTime]))
}

/** CPU seconds spent between two readings, by the processes alive at both: one that ended in between would
 *  otherwise take its whole past away from the sum. */
function cpuSpent(before: Map<number, number>, after: Map<number, number>): number {
  let spent = 0
  for (const [pid, cpu] of after) if (before.has(pid)) spent += cpu - before.get(pid)!
  return spent
}

/** Memory of these processes in MB: private bytes on Windows, resident size elsewhere. */
function memoryMB(pids: number[]): number | null {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync(
        'powershell',
        [
          '-NoProfile',
          '-Command',
          `(Get-Process -Id ${pids.join(',')} -ErrorAction SilentlyContinue | Measure-Object -Property PrivateMemorySize64 -Sum).Sum`,
        ],
        { encoding: 'utf8' },
      )
      return Math.round(Number(out.trim()) / 2 ** 20)
    }
    const out = execFileSync('ps', ['-o', 'rss=', '-p', pids.join(',')], { encoding: 'utf8' })
    return Math.round(out.split('\n').reduce((sum, line) => sum + (Number(line.trim()) || 0), 0) / 1024)
  } catch {
    return null
  }
}

export async function run(
  browser: Browser,
  base: string,
  cookies: Map<string, string>,
  canvas: SeededCanvas,
  gestures: Gesture[],
): Promise<RunData> {
  const browserCdp = await browser.target().createCDPSession()
  const { page, cdp } = await openPage(browser, base, cookies)
  const shots: Shot[] = []
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    shots.push({ t: (metadata.timestamp ?? 0) * 1000, jpeg: Buffer.from(data, 'base64') })
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
  })
  const recording = (on: boolean) =>
    on
      ? cdp.send('Page.startScreencast', {
          format: 'jpeg',
          quality: 70,
          maxWidth: 800,
          maxHeight: 500,
          everyNthFrame: 1,
        })
      : cdp.send('Page.stopScreencast')
  const data: RunData = {
    windows: {},
    probe: { raf: [], camera: [], longtasks: [] },
    shots,
    masks: {},
    docsMs: null,
    pageDocsMs: null,
    idleCpuPct: null,
    memoryMB: null,
    viewportWidth: 0,
  }

  try {
    await recording(true)
    const first = canvas.frames.filter((f) => f.pageId === canvas.pages[0]).sort((a, b) => a.y - b.y || a.x - b.x)[0]!
    const opened = epochNow()
    await page.goto(`${base}/c/${canvas.id}?frame=${first.id}`, { waitUntil: 'domcontentloaded' })
    await page.waitForSelector('.world iframe')
    data.viewportWidth = await page.evaluate(() => window.innerWidth)
    data.docsMs = await waitDocs(page, opened, OPEN_CAP_MS)
    /* settled: a second with no long task */
    for (let i = 0; i < 50; i++) {
      const busy = await page.evaluate(
        (t) => (window as unknown as { __bench: Probe }).__bench.longtasks.some((l) => l.t + l.ms > t),
        epochNow() - 1000,
      )
      if (!busy) break
      await sleep(200)
    }
    data.windows.open = { start: opened, inputEnd: opened, end: epochNow() }
    /* once settled: some of the editor's chrome (the getting-started card) shows up after the canvas */
    data.masks.open = await chromeMask(page)

    const center = await stageCenter(page)
    /* `act` resolves to when its last input was sent */
    const gesture = async (name: Gesture, act: () => Promise<number>, settle = SETTLE_MS) => {
      if (!gestures.includes(name)) return
      const from = (GESTURES[name] as { from?: number }).from ?? null
      const scale = await currentScale(page)
      if (from !== null && Math.abs(scale / from - 1) > 0.05) {
        await zoom(cdp, center, from / scale, 30)
        await sleep(SETTLE_MS)
      }
      data.masks[name] = await chromeMask(page)
      const start = epochNow()
      const inputEnd = await act()
      await sleep(settle)
      data.windows[name] = { start, inputEnd, end: epochNow() }
    }
    /* a dialog or banner over the canvas would take the input meant for it */
    const over = await page.evaluate((c) => {
      const el = document.elementFromPoint(c.x, c.y)
      const stage = document.querySelector('.world')!.parentElement!
      return el && (el === stage || stage.contains(el)) ? null : (el?.outerHTML.slice(0, 160) ?? 'nothing')
    }, center)
    if (over) throw new Error(`something covers the canvas: ${over}`)

    await gesture('drag', async () => {
      /* by the title of the frame nearest the stage's centre, 300 px right and back */
      const title = await page.evaluate((c) => {
        const titles = [...document.querySelectorAll('[data-frame-title]')].map((el) => el.getBoundingClientRect())
        const near = titles.sort((a, b) => Math.hypot(a.x - c.x, a.y - c.y) - Math.hypot(b.x - c.x, b.y - c.y))[0]
        return (
          near && { x: Math.round(near.left + Math.min(40, near.width / 2)), y: Math.round(near.top + near.height / 2) }
        )
      }, center)
      if (!title) throw new Error('no frame title on screen to drag by')
      await drag(cdp, title, { x: title.x + 300, y: title.y }, 30)
      await sleep(500)
      return drag(cdp, { x: title.x + 300, y: title.y }, title, 30)
    })
    await gesture('zoomOut', async () => zoom(cdp, center, 0.1 / (await currentScale(page)), 40))
    await gesture('panFar', () => wheel(cdp, center, 60, { dx: 20 }))
    await gesture('zoomIn', async () => zoom(cdp, center, 1 / (await currentScale(page)), 60))
    await gesture('panNear', () => wheel(cdp, center, 60, { dx: -20 }))
    await gesture('fit', () => press(page, cdp, 'fit'), 2500)

    /* idle: no recording and no rAF sampling, which would keep the page busy */
    await recording(false)
    await page.evaluate(() => (window as unknown as { __bench: { pause(): void } }).__bench.pause())
    const before = await chromeCpu(browserCdp)
    const idleStart = epochNow()
    await sleep(IDLE_MS)
    const after = await chromeCpu(browserCdp)
    data.windows.idle = { start: idleStart, inputEnd: idleStart, end: epochNow() }
    data.idleCpuPct = Math.round((cpuSpent(before, after) / (IDLE_MS / 1000)) * 100)
    await page.evaluate(() => (window as unknown as { __bench: { resume(): void } }).__bench.resume())
    await recording(true)

    if (canvas.pages.length > 1)
      await gesture(
        'pages',
        async () => {
          const pressed = await press(page, cdp, 'nextPage')
          data.pageDocsMs = await waitDocs(page, pressed, OPEN_CAP_MS)
          return press(page, cdp, 'previousPage')
        },
        2500,
      )
    await recording(false)
    data.memoryMB = memoryMB([...(await chromeCpu(browserCdp)).keys()])
    data.probe = await page.evaluate(() => {
      const { raf, camera, longtasks } = (window as unknown as { __bench: Probe }).__bench
      return { raf, camera, longtasks }
    })
  } finally {
    await page.browserContext().close()
    await browserCdp.detach().catch(() => {})
  }
  return data
}
