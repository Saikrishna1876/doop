import { createHmac } from 'node:crypto'
import { base64DataUris, newInlineData } from '../shared/inlineData.ts'
import { MAX_FONT_BYTES } from '../shared/fonts.ts'
import { imageType, MAX_ASSET_BYTES, storeInlineAssets, type AssetMeta } from './assets.ts'
import { env } from './env.ts'
import { sniffFont } from './fontFile.ts'
import { WriteRefusedError } from './writeRefusal.ts'

export const INLINE_REFUSAL = 'This edit embeds base64 data. Upload images and fonts separately and use their URLs.'

// Bound the number of storage requests a single document can trigger.
const MAX_FILES = 256

function inlineFile(canvasId: string, mime: string, payload: string) {
  // Plain text, scripts and other file types cannot become hosted resources.
  if (!/^(?:image\/|font\/|application\/(?:octet-stream$|.*(?:font|woff|opentype|truetype)))/.test(mime))
    throw new WriteRefusedError(INLINE_REFUSAL)
  // Buffer.from silently ignores invalid input and padding.
  const encoded = payload.replace(/\s/g, '')
  if (
    !/^[a-z0-9+/_-]+={0,2}$/i.test(encoded) ||
    encoded.length % 4 === 1 ||
    (encoded.endsWith('=') && encoded.length % 4 !== 0)
  )
    throw new WriteRefusedError(INLINE_REFUSAL)
  const buf = Buffer.from(encoded, 'base64')
  const font = sniffFont(buf)
  const type = font ?? imageType(buf)
  if (!type || buf.length > (font ? MAX_FONT_BYTES : MAX_ASSET_BYTES)) throw new WriteRefusedError(INLINE_REFUSAL)
  const id = createHmac('sha256', env.BETTER_AUTH_SECRET)
    .update('doop:frame-asset\0')
    .update(canvasId)
    .update('\0')
    .update(buf)
    .digest('base64url')
  return { asset: { ...type, id, size: buf.length }, buf }
}

/** Resolve URLs before uploading anything. Design Sync compares this form
 * with the last snapshot, even after a restart. An asset URL grants public
 * access, so the ID must be unguessable and specific to this canvas. */
export function frameAssets(canvasId: string, html: string, held: string | (() => string) = '') {
  const files = new Map<string, { asset: AssetMeta; buf: Buffer }>()
  const urls = new Map<string, string>()
  const parts: string[] = []
  let at = 0
  let previous: string | undefined
  const existing = () => (previous ??= typeof held === 'function' ? held() : held)
  for (const { start, end, uri, mime, payload, carried } of base64DataUris(html, existing)) {
    if (carried) continue
    if (end < html.length && !/[\s"'`)>#,&]/.test(html[end]!)) throw new WriteRefusedError(INLINE_REFUSAL)
    let url = urls.get(uri)
    if (!url) {
      const file = inlineFile(canvasId, mime, payload)
      const { id, ext } = file.asset
      files.set(id, file)
      if (files.size > MAX_FILES)
        throw new WriteRefusedError(`A frame can import at most ${MAX_FILES} different inline files at once.`)
      // A captured page can have a <base> pointing at a different site.
      url = `${env.BETTER_AUTH_URL}/a/${id}.${ext}`
      urls.set(uri, url)
    }
    parts.push(html.slice(at, start), url)
    at = end
  }
  const rewritten = at ? parts.join('') + html.slice(at) : html
  if (newInlineData(rewritten, existing).length) throw new WriteRefusedError(INLINE_REFUSAL)
  if (!files.size) return
  return {
    html: rewritten,
    save: (uploadedBy: string, ownerId?: string) => storeInlineAssets(files, { canvasId, uploadedBy, ownerId }),
  }
}
