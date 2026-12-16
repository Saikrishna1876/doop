/* The synthetic canvases: frames shaped like what people put on a canvas (landing pages, cards and phone screens)
   in a grid on one page, each frame its own design. Fonts are the system's and photos come from the bench's asset
   server, so nothing loads from the network. The photos are generated (photos()), not committed. */
import { writeFileSync } from 'node:fs'
import path from 'node:path'
import sharp from 'sharp'

export interface SyntheticFrame {
  name: string
  x: number
  y: number
  width: number
  height: number
  html: string
}

const PHOTOS = 8
const PALETTES = [
  { bg: '#0b1020', fg: '#eef1ff', muted: '#9aa3c7', accent: '#6c7cff', card: '#141a33' },
  { bg: '#fbf8f3', fg: '#1d1a16', muted: '#6b645a', accent: '#d9622b', card: '#ffffff' },
  { bg: '#f4f7f5', fg: '#10231b', muted: '#5b6e64', accent: '#1f8a5b', card: '#ffffff' },
  { bg: '#111111', fg: '#f5f5f5', muted: '#a3a3a3', accent: '#f5c542', card: '#1b1b1b' },
  { bg: '#ffffff', fg: '#0f172a', muted: '#64748b', accent: '#e11d74', card: '#f8fafc' },
  { bg: '#f2f0ff', fg: '#1e1442', muted: '#665c8f', accent: '#7c3aed', card: '#ffffff' },
]
const FONTS = ['system-ui, sans-serif', 'Georgia, serif', '"Segoe UI", Roboto, sans-serif', 'ui-monospace, monospace']
const WORDS = 'design canvas agent frame layout launch review ship team pixel motion system color type grid flow'.split(
  ' ',
)

/** `count` words from a fixed list, different for every seed `n`. */
function words(n: number, count: number): string {
  return Array.from({ length: count }, (_, i) => WORDS[(n * 7 + i * 3) % WORDS.length]).join(' ')
}

/** Each frame names its photos with its own query, so no two frames share a decoded image. */
function photo(assets: string, n: number, k: number): string {
  return `${assets}/photo-${(n + k) % PHOTOS}.jpg?f=${n}-${k}`
}

function document(n: number, body: string, css: string): string {
  const p = PALETTES[n % PALETTES.length]!
  return `<!doctype html><html><head><meta charset="utf-8"><style>
*{margin:0;box-sizing:border-box}
body{font-family:${FONTS[n % FONTS.length]};background:${p.bg};color:${p.fg}}
.muted{color:${p.muted}}.accent{background:${p.accent};color:#fff}.card{background:${p.card}}
img{display:block;width:100%;object-fit:cover}
${css}</style></head><body>${body}</body></html>`
}

function landing(n: number, assets: string): string {
  const features = Array.from(
    { length: 6 },
    (_, i) =>
      `<div class="card feat"><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><circle cx="12" cy="12" r="${4 + i}"/><path d="M4 ${8 + i}h16"/></svg><h3>${words(n + i, 2)}</h3><p class="muted">${words(n + i, 18)}</p></div>`,
  ).join('')
  const quotes = Array.from(
    { length: 3 },
    (_, i) =>
      `<figure class="card quote"><img src="${photo(assets, n, 3 + i)}" alt=""><blockquote>${words(n + i * 5, 24)}</blockquote></figure>`,
  ).join('')
  return document(
    n,
    `<nav><b>${words(n, 1)}</b><span class="muted">${words(n + 1, 4)}</span><a class="btn accent">Start</a></nav>
<header class="hero"><div><h1>${words(n, 5)}</h1><p class="muted">${words(n + 2, 30)}</p><a class="btn accent">${words(n, 2)}</a></div><img src="${photo(assets, n, 0)}" alt=""></header>
<section class="grid">${features}</section>
<section class="wide"><img src="${photo(assets, n, 1)}" alt=""><img src="${photo(assets, n, 2)}" alt=""></section>
<section class="grid">${quotes}</section>
<section class="cta accent"><h2>${words(n + 3, 6)}</h2></section>
<footer class="muted">${words(n + 4, 40)}</footer>`,
    `nav{display:flex;gap:24px;align-items:center;padding:28px 80px}nav span{flex:1}
.btn{display:inline-block;padding:14px 22px;border-radius:10px;font-weight:600}
.hero{display:grid;grid-template-columns:1fr 1fr;gap:56px;padding:80px}.hero h1{font-size:68px;line-height:1.05}
.hero p{margin:24px 0;font-size:19px;line-height:1.6}.hero img{height:520px;border-radius:24px}
.grid{display:grid;grid-template-columns:repeat(3,1fr);gap:24px;padding:60px 80px}
.feat,.quote{padding:32px;border-radius:20px;box-shadow:0 10px 40px rgba(0,0,0,.08)}.feat h3{margin:16px 0 8px;font-size:22px}
.feat p,.quote blockquote{line-height:1.6}.quote img{height:220px;border-radius:14px;margin-bottom:18px}
.wide{display:grid;grid-template-columns:2fr 1fr;gap:24px;padding:60px 80px}.wide img{height:620px;border-radius:24px}
.cta{margin:60px 80px;padding:120px 80px;border-radius:32px;text-align:center}.cta h2{font-size:52px}
footer{padding:80px;line-height:1.8;columns:3}`,
  )
}

function card(n: number, assets: string): string {
  /* one card in five carries an endless animation, as live designs do */
  const live = n % 5 === 0 ? '<i class="pulse accent"></i>' : ''
  return document(
    n,
    `<article class="card"><img src="${photo(assets, n, 0)}" alt="">${live}<h3>${words(n, 3)}</h3><p class="muted">${words(n + 1, 14)}</p></article>`,
    `.card{height:100vh;padding:20px;display:flex;flex-direction:column;gap:10px;position:relative}.card img{height:150px;border-radius:12px}
h3{font-size:20px}p{font-size:14px;line-height:1.5}
.pulse{position:absolute;top:30px;right:30px;width:14px;height:14px;border-radius:50%;animation:p 1.2s ease-in-out infinite}
@keyframes p{50%{transform:scale(1.6);opacity:.4}}`,
  )
}

function phone(n: number, assets: string): string {
  const rows = Array.from(
    { length: 7 },
    (_, i) =>
      `<li class="card"><img src="${photo(assets, n, i)}" alt=""><div><b>${words(n + i, 2)}</b><p class="muted">${words(n + i, 7)}</p></div></li>`,
  ).join('')
  return document(
    n,
    `<header><h1>${words(n, 2)}</h1><input placeholder="${words(n, 1)}"></header><ul>${rows}</ul><nav class="accent">${words(n, 4)}</nav>`,
    `header{padding:56px 20px 16px}h1{font-size:30px}input{margin-top:14px;width:100%;padding:12px;border-radius:12px;border:0}
ul{list-style:none;padding:0 16px;display:grid;gap:12px}li{display:flex;gap:12px;padding:10px;border-radius:14px}
li img{width:64px;height:64px;border-radius:10px;flex:none}p{font-size:13px;margin-top:4px}
nav{position:fixed;left:16px;right:16px;bottom:20px;padding:18px;border-radius:20px;text-align:center}`,
  )
}

const KINDS = [
  { make: landing, width: 1440, height: 4000, share: 0.25 },
  { make: card, width: 400, height: 300, share: 0.42 },
  { make: phone, width: 390, height: 844, share: 0.33 },
]
const PER_ROW = 10
const GAP = 160

/** `count` frames: a quarter landing pages, then cards, then phone screens, each kind in rows of ten. */
export function syntheticFrames(count: number, assets: string): SyntheticFrame[] {
  const frames: SyntheticFrame[] = []
  let y = 0
  let n = 0
  for (const [i, kind] of KINDS.entries()) {
    const total = i === KINDS.length - 1 ? count - n : Math.round(count * kind.share)
    for (let k = 0; k < total; k += PER_ROW) {
      for (let col = 0; col < Math.min(PER_ROW, total - k); col++, n++)
        frames.push({
          name: `${kind.make.name} ${n + 1}`,
          x: col * (kind.width + GAP),
          y,
          width: kind.width,
          height: kind.height,
          html: kind.make(n, assets),
        })
      y += kind.height + GAP
    }
  }
  return frames
}

/** The photos the synthetic frames show, made once into `dir`: soft gradients with grain, which decode and
 *  raster like photographs, at a photograph's size. */
export async function photos(dir: string): Promise<void> {
  const width = 1200
  const height = 800
  for (let i = 0; i < PHOTOS; i++) {
    const pixels = Buffer.alloc(width * height * 3)
    let seed = i + 1
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        seed = (seed * 1103515245 + 12345) & 0x7fffffff
        const grain = (seed % 40) - 20
        const o = (y * width + x) * 3
        pixels[o] = (((x / width) * 255 + i * 40) % 255) + grain
        pixels[o + 1] = (((y / height) * 200 + i * 25) % 255) + grain
        pixels[o + 2] = ((((x + y) / (width + height)) * 255 + i * 60) % 255) + grain
      }
    await sharp(pixels, { raw: { width, height, channels: 3 } })
      .jpeg({ quality: 82 })
      .toFile(path.join(dir, `photo-${i}.jpg`))
  }
  writeFileSync(path.join(dir, '.complete'), '')
}
