/* The bench's database and the asset server its frames load from.

   The seed is built once through the working tree's server, as a person would make the canvases (REST, signed
   in), and kept in the temp directory: a run copies it for each build's server. It is rebuilt when the
   fixtures, the generators or the database schema change. */
import { createHash } from 'node:crypto'
import {
  createReadStream,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { createServer, type Server as HttpServer } from 'node:http'
import path from 'node:path'
import { boot, freePort } from '../../tests/harness.ts'
import { signedIn } from '../bench/server.ts'
import { ROOT, WORK_DIR, lastMigration } from './builds.ts'
import { photos, syntheticFrames } from './synthetic.ts'

export const ASSET_PORT = Number(process.env.BENCH_ASSET_PORT ?? 4499)
const ASSETS = `http://127.0.0.1:${ASSET_PORT}`
const FIXTURES = path.join(import.meta.dirname, 'fixtures')
const SITE = path.join(FIXTURES, 'doop-site', 'canvas.json')
const PHOTOS_DIR = path.join(WORK_DIR, 'photos')
export const EMAIL = 'bench@doop.test'
export const PASSWORD = 'password12345'

export interface SeededCanvas {
  id: string
  /** the page ids in order; frames open on the first */
  pages: string[]
  frames: { id: string; pageId: string; x: number; y: number; width: number; height: number; html: string }[]
}

export interface Seed {
  data: string
  canvases: Record<string, SeededCanvas>
}

/** The canvases a seed holds: Kevin's doop.design canvas once its fixture is captured (capture.ts), and two
 *  synthetic ones. */
export function canvasNames(): string[] {
  return [...(existsSync(SITE) ? ['doop-site'] : []), 'synthetic-60', 'synthetic-400']
}

interface FixtureCanvas {
  pages: { id: string; name: string }[]
  frames: { pageId: string; name: string; x: number; y: number; width: number; height: number; html: string }[]
}

/** The seed for the working tree's schema, built when missing. */
export async function ensureSeed(): Promise<Seed> {
  const inputs = createHash('sha1')
  for (const file of ['seed.ts', 'synthetic.ts']) inputs.update(readFileSync(path.join(import.meta.dirname, file)))
  if (existsSync(SITE)) inputs.update(readFileSync(SITE))
  inputs.update(`${lastMigration(ROOT)}|${ASSETS}`)
  const dir = path.join(WORK_DIR, 'seeds', inputs.digest('hex').slice(0, 12))
  const manifest = path.join(dir, 'seed.json')
  if (existsSync(manifest))
    return { ...(JSON.parse(readFileSync(manifest, 'utf8')) as Seed), data: path.join(dir, 'data') }

  const building = `${dir}-building`
  rmSync(building, { recursive: true, force: true })
  mkdirSync(building, { recursive: true })
  console.log('[bench] seeding the canvases, kept for later runs')
  const server = await boot({ PORT: String(await freePort()), TERSE_ACTOR_URL: '' }, building)
  try {
    const user = await signedIn(server, 'sign-up', { email: EMAIL, password: PASSWORD, name: 'Bench User' })
    /* the questionnaire a new account is asked first would cover the canvas: skipped, as a person would */
    const skipped = await user.put('/api/me/onboarding', { role: null, intent: null })
    if (!skipped.ok) throw new Error(`onboarding: ${skipped.status} ${await skipped.text()}`)
    const canvases: Record<string, SeededCanvas> = {}
    for (const name of canvasNames()) {
      const fixture: FixtureCanvas =
        name === 'doop-site'
          ? (JSON.parse(readFileSync(SITE, 'utf8').replaceAll('{{assets}}', `${ASSETS}/doop-site`)) as FixtureCanvas)
          : {
              pages: [{ id: 'page1', name: 'Page 1' }],
              frames: syntheticFrames(Number(name.split('-')[1]), `${ASSETS}/synthetic`).map((f) => ({
                ...f,
                pageId: 'page1',
              })),
            }
      const id = ((await (await user.post('/api/canvases', { name })).json()) as { id: string }).id
      /* the first page keeps the id the canvas was made with; the others are the fixture's */
      const first = `${id}:page1`
      const pageIds = new Map(fixture.pages.map((p, i) => [p.id, i === 0 ? first : p.id]))
      if (fixture.pages.length > 1) {
        const res = await user.put(`/api/canvases/${id}/pages`, {
          pages: fixture.pages.map((p) => ({ id: pageIds.get(p.id), name: p.name })),
          expectedPages: [{ id: first, name: 'Page 1' }],
        })
        if (!res.ok) throw new Error(`${name}: pages ${res.status} ${await res.text()}`)
      }
      const frames: SeededCanvas['frames'] = []
      for (const f of fixture.frames) {
        const pageId = pageIds.get(f.pageId) ?? first
        /* a canvas with one page has no page list, and takes no pageId */
        const res = await user.post(`/api/canvases/${id}/frames`, {
          ...f,
          pageId: fixture.pages.length > 1 ? pageId : undefined,
        })
        if (!res.ok) throw new Error(`${name}: frame ${res.status} ${await res.text()}`)
        const made = (await res.json()) as { id: string; html: string }
        frames.push({
          id: made.id,
          pageId,
          x: f.x,
          y: f.y,
          width: f.width,
          height: f.height,
          html: made.html ?? f.html,
        })
      }
      canvases[name] = { id, pages: [...pageIds.values()], frames }
      console.log(`[bench]   ${name}: ${frames.length} frames on ${fixture.pages.length} page(s)`)
    }
    await server.settleWrites()
    writeFileSync(path.join(building, 'seed.json'), JSON.stringify({ canvases }))
  } finally {
    await server.stop({ keepData: true })
  }
  rmSync(dir, { recursive: true, force: true })
  renameSync(building, dir)
  return ensureSeed()
}

const TYPES: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
}

/** Serves /synthetic/* (the generated photos) and /doop-site/* (the captured canvas's assets) on ASSET_PORT,
 *  the one address every seeded frame names. */
export async function startAssetServer(): Promise<HttpServer> {
  if (!existsSync(path.join(PHOTOS_DIR, '.complete'))) {
    mkdirSync(PHOTOS_DIR, { recursive: true })
    await photos(PHOTOS_DIR)
  }
  const roots: Record<string, string> = {
    synthetic: PHOTOS_DIR,
    'doop-site': path.join(FIXTURES, 'doop-site', 'assets'),
  }
  const server = createServer((req, res) => {
    const [, root, ...rest] = new URL(req.url ?? '/', ASSETS).pathname.split('/')
    const dir = roots[root ?? '']
    const file = dir && path.join(dir, path.basename(rest.join('/')))
    if (!file || !existsSync(file) || !statSync(file).isFile()) return void res.writeHead(404).end()
    res.writeHead(200, {
      'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream',
      'Cache-Control': 'public, max-age=3600',
      /* fonts are loaded across origins */
      'Access-Control-Allow-Origin': '*',
    })
    createReadStream(file).pipe(res)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', (error) =>
      reject(new Error(`the asset server cannot listen on ${ASSET_PORT} (BENCH_ASSET_PORT): ${error.message}`)),
    )
    server.listen(ASSET_PORT, '127.0.0.1', resolve)
  })
  return server
}
