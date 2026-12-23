/* `node scripts/bench-canvas/capture.ts --canvas=<id> --base=<origin>`, with an agent key
   (Settings → Agent keys) in DOOP_AGENT_KEY: copies a real canvas into the bench's fixtures, read only, over MCP.

   Every frame is read with its components written out (get_frame expand_components), so the copy renders as
   the original without its components or tokens. The blocks Doop manages (tokens, fonts, web fonts) become plain
   ones, so the bench's server keeps them as they are. Every image, font and stylesheet a frame loads is
   downloaded into the fixture's assets/ and named `{{assets}}/<file>`, which the seed points at the bench's
   asset server: no run touches the network. Links people would click (<a href>) are left alone. */
import { createHash } from 'node:crypto'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { parseArgs } from 'node:util'

const { values: args } = parseArgs({
  options: {
    canvas: { type: 'string' },
    base: { type: 'string' },
    out: { type: 'string', default: path.join(import.meta.dirname, 'fixtures', 'doop-site') },
  },
})
if (!args.canvas?.trim() || !args.base?.trim()) throw new Error('Specify --canvas=<id> and --base=<origin>')
const key = process.env.DOOP_AGENT_KEY
if (!key) throw new Error('DOOP_AGENT_KEY is not set: an agent key from Settings → Agent keys')

/** Google Fonts answers with woff2 only to a browser it recognises. */
const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
const AGENT = 'Bench capture'

interface CanvasInfo {
  name: string
  pages: { id: string; name: string }[]
  frames: { id: string; pageId: string; name: string; x: number; y: number; width: number; height: number }[]
}

async function tool(name: string, toolArgs: Record<string, unknown>): Promise<unknown> {
  const res = await fetch(`${args.base}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name, arguments: { ...toolArgs, agent_name: AGENT } },
    }),
  })
  if (res.status !== 200) throw new Error(`${name}: HTTP ${res.status} ${await res.text()}`)
  const body = (await res.json()) as { result: { isError?: boolean; content: { text?: string }[] } }
  if (body.result.isError) throw new Error(`${name}: ${body.result.content.map((block) => block.text).join('\n')}`)
  /* the data is the first block; a notice (open feedback, queued cards) may follow it */
  return JSON.parse(body.result.content[0]?.text ?? '')
}

const assetsDir = path.join(args.out, 'assets')
/** url → the file it was saved as, or null when it could not be fetched (left pointing at the network,
 *  which the bench's browser cannot reach, so it fails the same way every run) */
const saved = new Map<string, string | null>()

async function localize(url: string): Promise<string | null> {
  if (saved.has(url)) return saved.get(url) ?? null
  saved.set(url, null)
  const res = await fetch(url, { headers: { 'User-Agent': BROWSER_UA } }).catch(() => null)
  const type = res?.headers.get('content-type') ?? ''
  /* only what a page loads to draw itself: a link to an installer or a page is no asset */
  if (!res?.ok || !TYPES[type.split(';')[0]!.trim()]) {
    console.log(`  skipped ${url} (${res ? `${res.status} ${type}` : 'unreachable'})`)
    /* an unread body keeps downloading, and the process alive */
    await res?.body?.cancel()
    return null
  }
  let body: Buffer | string = Buffer.from(await res.arrayBuffer())
  /* a stylesheet loads fonts and images of its own */
  if (type.startsWith('text/css')) body = await rewrite(latinOnly(url, body.toString('utf8')), new URL(url))
  const ext = TYPES[type.split(';')[0]!.trim()]!
  const file = `${createHash('sha1').update(url).digest('hex').slice(0, 16)}${ext}`
  writeFileSync(path.join(assetsDir, file), body)
  saved.set(url, file)
  return file
}

/** Google Fonts serves a file per alphabet, each block headed by its name in a comment. The canvas is written in
 *  Latin: the other alphabets' files are never loaded, and are left out of the copy. */
function latinOnly(url: string, css: string): string {
  if (new URL(url).hostname !== 'fonts.googleapis.com') return css
  return css
    .split(/(?=\/\*\s*[\w-]+\s*\*\/)/)
    .filter((block) => /^\/\*\s*latin(-ext)?\s*\*\//.test(block) || !block.startsWith('/*'))
    .join('')
}

/** The kinds of file a frame loads to draw itself, and the extension each is saved with. */
const TYPES: Record<string, string> = {
  'text/css': '.css',
  'font/woff2': '.woff2',
  'font/woff': '.woff',
  'font/ttf': '.ttf',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/avif': '.avif',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'image/x-icon': '.ico',
  'image/vnd.microsoft.icon': '.ico',
}

/** Every absolute URL a document or stylesheet loads, swapped for its local copy. */
async function rewrite(text: string, base?: URL): Promise<string> {
  const links = new Set([...text.matchAll(/<a\b[^>]*?\bhref=["']([^"']+)["']/gi)].map((m) => m[1]))
  /* as written in the text → the URL it loads */
  const found = new Map<string, string>()
  /* commas belong to URLs (Google Fonts' `ital,wght@0,400`); one that ends a URL is punctuation */
  for (const [match] of text.matchAll(/https?:\/\/[^\s"'()<>\\]+/g)) {
    const written = match.replace(/&quot;.*$/, '').replace(/[.,;]+$/, '')
    if (!links.has(written)) found.set(written, written.replace(/&amp;/g, '&'))
  }
  /* a relative url() in a downloaded stylesheet */
  if (base)
    for (const m of text.matchAll(/url\(\s*["']?(?!data:|https?:|\{\{)([^"')]+)["']?\s*\)/g))
      found.set(m[1]!, new URL(m[1]!, base).href)
  /* in a frame, a path from the site's root (`/_astro/photo.jpg`, an importer's `/a/…`) loads from the canvas's
     own server, which the bench's is not */
  else
    for (const [written] of text.matchAll(/(?<=\b(?:src|srcset|poster|href)=["']|url\(\s*["']?)\/(?!\/)[^"')\s]+/g))
      if (!links.has(written)) found.set(written, new URL(written, args.base).href)
  let out = text
  for (const [written, url] of found) {
    const file = await localize(url)
    /* a stylesheet is saved as it is served, beside what it loads; only canvas.json has its placeholders filled in */
    if (file) out = out.split(written).join(base ? file : `{{assets}}/${file}`)
  }
  return out
}

/** Doop's managed blocks as plain ones: the copy keeps what the original rendered. The copy has no components, so
 *  the server would drop their stylesheets, links and scripts if they kept their marks. */
function unmanaged(html: string): string {
  return html.replace(
    /(<(?:style|link|script)\b[^>]*?)\s+data-doop-(?:tokens|fonts|webfonts|component-css|component-head|component-source)(?:="[^"]*")?/g,
    '$1',
  )
}

const canvas = (await tool('get_canvas', { canvas_id: args.canvas })) as CanvasInfo
console.log(`${canvas.name}: ${canvas.frames.length} frames on ${canvas.pages.length} pages`)
rmSync(args.out, { recursive: true, force: true })
mkdirSync(assetsDir, { recursive: true })
const frames = []
for (const [i, info] of canvas.frames.entries()) {
  const { html } = (await tool('get_frame', { frame_id: info.id, expand_components: true })) as { html: string }
  console.log(`  ${i + 1}/${canvas.frames.length} ${info.name}`)
  frames.push({ ...info, html: await rewrite(unmanaged(html)) })
}
writeFileSync(
  path.join(args.out, 'canvas.json'),
  JSON.stringify({ source: `${args.base}/c/${args.canvas}`, name: canvas.name, pages: canvas.pages, frames }, null, 1),
)
console.log(`saved ${frames.length} frames and ${[...saved.values()].filter(Boolean).length} assets to ${args.out}`)
