/* Blank frames: how long frames on screen showed nothing where their design has something, from a run's screen
   recording.

   Each frame is first rendered alone as a reference (cached by its HTML). A recorded screen image is cut into
   16 px cells over every frame of the shown page; a cell is judged only where the frame's own reference has
   texture there (a plain background cannot tell painted from blank), and it is blank when the screen there is
   flat. A frame with at least three judged cells is blank when half of them are. Cells under the editor's chrome
   are skipped. Recorded images are read at most every 50 ms. */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import type { Browser } from 'puppeteer-core'
import sharp from 'sharp'
import { launch } from './browser.ts'
import { WORK_DIR } from './builds.ts'
import type { Gesture, Mask, RunData } from './run.ts'
import type { SeededCanvas } from './seed.ts'

const REF_DIR = path.join(WORK_DIR, 'refs')
const REF_SCALE = 0.25
const CELL = 16
/** luminance spread under which a screen cell is flat */
const FLAT = 2.5
/** reference spread over which a cell has something to see */
const TEXTURED = 8
const MIN_JUDGED = 3
const SHOT_EVERY_MS = 50

interface Gray {
  data: Buffer
  width: number
  height: number
}

type Frame = SeededCanvas['frames'][number]

function refFile(f: Frame): string {
  return path.join(
    REF_DIR,
    `${createHash('sha1').update(f.html).digest('hex').slice(0, 16)}-${f.width}x${f.height}.png`,
  )
}

/** Render every frame of `canvas` that has no reference yet, in a browser of its own: should a frame bring Chrome
 *  down, only that frame goes without a reference, and is not judged. That browser keeps sandboxed iframes in their
 *  parent's process, which paints the same: a sandboxed iframe written into a tab still on about:blank
 *  (`setContent`) fails a check in Chrome's browser process when they run apart, fatal from Chrome 158. */
export async function ensureReferences(canvas: SeededCanvas): Promise<void> {
  mkdirSync(REF_DIR, { recursive: true })
  const missing = canvas.frames.filter((f) => !existsSync(refFile(f)))
  if (!missing.length) return
  console.log(`[bench] rendering ${missing.length} reference frames, kept for later runs`)
  let browser: Browser | null = null
  for (const f of missing) {
    browser ??= await launch({ isolateSandboxedIframes: false })
    try {
      const page = await browser.newPage()
      await page.setViewport({ width: f.width, height: f.height, deviceScaleFactor: REF_SCALE })
      await page.setContent(f.html, { waitUntil: 'load', timeout: 30_000 }).catch(() => {})
      await page.evaluate(() => document.fonts.ready).catch(() => {})
      const png = await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: f.width, height: f.height } })
      await sharp(png).greyscale().png().toFile(refFile(f))
      await page.close()
    } catch (error) {
      console.warn(`[bench] no reference for frame ${f.id} (${(error as Error).message}): it is not judged`)
      await browser.close().catch(() => {})
      browser = null
    }
  }
  await browser?.close()
}

async function gray(input: Buffer | string): Promise<Gray> {
  const { data, info } = await sharp(input).greyscale().raw().toBuffer({ resolveWithObject: true })
  return { data, width: info.width, height: info.height }
}

/** The spread of luminance over a rectangle, or null when it is empty. */
function spread(img: Gray, x0: number, y0: number, x1: number, y1: number): number | null {
  const left = Math.max(0, Math.floor(x0))
  const top = Math.max(0, Math.floor(y0))
  const right = Math.min(img.width, Math.ceil(x1))
  const bottom = Math.min(img.height, Math.ceil(y1))
  const n = (right - left) * (bottom - top)
  if (n <= 0) return null
  let sum = 0
  let squares = 0
  for (let y = top; y < bottom; y++)
    for (let x = left, o = y * img.width + left; x < right; x++, o++) {
      const v = img.data[o]!
      sum += v
      squares += v * v
    }
  const mean = sum / n
  return Math.sqrt(Math.max(0, squares / n - mean * mean))
}

function shownPage(canvas: SeededCanvas, search: string): string {
  const query = new URLSearchParams(search)
  const page = query.get('page')
  if (page) return page
  const frame = query.get('frame') && canvas.frames.find((f) => f.id === query.get('frame'))
  return frame ? frame.pageId : canvas.pages[0]!
}

/** Of the frames of the shown page in one screen image: how many could be judged (on screen, with enough texture
 *  to see), and how many of those are blank. */
function blankFrames(
  shot: Gray,
  shotScale: number,
  camera: RunData['probe']['camera'][number],
  frames: Frame[],
  refs: Map<Frame, Gray>,
  mask: Mask,
): { seen: number; blank: number } {
  const covered = new Set(mask.covered)
  let blank = 0
  let seen = 0
  for (const f of frames) {
    const ref = refs.get(f)
    if (!ref) continue
    const s = camera.scale
    const left = Math.max(camera.x + f.x * s, mask.left)
    const top = Math.max(camera.y + f.y * s, mask.top)
    const right = Math.min(camera.x + (f.x + f.width) * s, mask.left + mask.width)
    const bottom = Math.min(camera.y + (f.y + f.height) * s, mask.top + mask.height)
    if (right <= left || bottom <= top) continue
    let judged = 0
    let empty = 0
    for (let y = top; y < bottom; y += CELL)
      for (let x = left; x < right; x += CELL) {
        const cx = Math.floor((x + CELL / 2 - mask.left) / mask.step)
        const cy = Math.floor((y + CELL / 2 - mask.top) / mask.step)
        if (covered.has(cy * mask.cols + cx)) continue
        const x1 = Math.min(x + CELL, right)
        const y1 = Math.min(y + CELL, bottom)
        /* the same cell in the frame's own coordinates, then in its reference */
        const fx = (x - camera.x) / s - f.x
        const fy = (y - camera.y) / s - f.y
        const textured = spread(
          ref,
          fx * REF_SCALE,
          fy * REF_SCALE,
          (fx + (x1 - x) / s) * REF_SCALE,
          (fy + (y1 - y) / s) * REF_SCALE,
        )
        if (textured === null || textured < TEXTURED) continue
        judged++
        const onScreen = spread(shot, x * shotScale, y * shotScale, x1 * shotScale, y1 * shotScale)
        if (onScreen !== null && onScreen < FLAT) empty++
      }
    if (judged < MIN_JUDGED) continue
    seen++
    if (empty * 2 >= judged) blank++
  }
  return { seen, blank }
}

export interface Blank {
  /** frame-seconds of blank frames on screen, per window */
  seconds: Partial<Record<Gesture | 'open', number>>
  /** from navigation until the screen had frames and none of them blank, for good */
  completeMs: number | null
}

export async function analyse(data: RunData, canvas: SeededCanvas, viewportWidth: number): Promise<Blank> {
  const refs = new Map<Frame, Gray>()
  for (const f of canvas.frames) if (existsSync(refFile(f))) refs.set(f, await gray(refFile(f)))
  const camera = data.probe.camera
  const result: Blank = { seconds: {}, completeMs: null }
  for (const [name, win] of Object.entries(data.windows) as [
    Gesture | 'open',
    NonNullable<RunData['windows']['open']>,
  ][]) {
    const mask = data.masks[name]
    /* a dragged frame leaves its place empty, which is no blank frame */
    if (!mask || name === 'drag') continue
    const shots: RunData['shots'] = []
    /* the screencast sends an image only when the screen changes: the one shown when the window opens counts too */
    let shown: RunData['shots'][number] | undefined
    for (const s of data.shots) if (s.t <= win.start) shown = s
    if (shown) shots.push({ ...shown, t: win.start })
    const inWindow = data.shots.filter((s) => s.t > win.start && s.t <= win.end)
    /* thinned out, but the last image stays: it is what the screen showed until the window closed */
    for (const [i, s] of inWindow.entries())
      if (i === inWindow.length - 1 || s.t - (shots.at(-1)?.t ?? -Infinity) >= SHOT_EVERY_MS) shots.push(s)
    let analysed = false
    let seconds = 0
    /* since when every image has shown frames and none of them blank */
    let completeSince: number | null = null
    /* the camera as it was when each image was drawn: shots and camera log are both in time order */
    let at = -1
    for (const [i, s] of shots.entries()) {
      while (at + 1 < camera.length && camera[at + 1]!.t <= s.t) at++
      const cam = camera[at]
      if (!cam) continue
      analysed = true
      const img = await gray(s.jpeg)
      const page = shownPage(canvas, cam.search)
      const { seen, blank } = blankFrames(
        img,
        img.width / viewportWidth,
        cam,
        canvas.frames.filter((f) => f.pageId === page),
        refs,
        mask,
      )
      const next = shots[i + 1]?.t ?? win.end
      seconds += (blank * (next - s.t)) / 1000
      completeSince = seen && !blank ? (completeSince ?? s.t) : null
    }
    /* no image of the screen could be read: unknown, not zero */
    if (!analysed) continue
    result.seconds[name] = Math.round(seconds * 100) / 100
    /* never complete (no frame seen, or still blank at the end) is no time at all */
    if (name === 'open' && completeSince !== null) result.completeMs = Math.round(completeSince - win.start)
  }
  return result
}
