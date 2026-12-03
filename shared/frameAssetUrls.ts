import { DecodingMode, EntityDecoder, htmlDecodeTree } from 'entities/decode'
import { htmlTokens } from './htmlTokens.ts'

/** Asset IDs come from nanoid(10). Only these paths belong to Doop inside a frame. */
export function isFrameAssetPath(url: string): boolean {
  return /^\/a\/[\w-]{10}\.(?:png|jpg|webp|gif|svg|ttf|otf|woff2?)(?:[?#].*)?$/.test(url)
}

const URL_ATTRIBUTES = new Set(['src', 'href', 'xlink:href', 'poster', 'background', 'data'])
const ATTRIBUTE = /([^\s"'<>/=]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g
/* Consume comments, escapes and unfinished strings before looking for more URLs. */
const CSS_TOKEN =
  /\/\*[\s\S]*?(?:\*\/|$)|\\[\s\S]|"(?:\\[\s\S]|[^"\\\r\n\f])*(?:"|\\?$|(?=[\r\n\f]))|'(?:\\[\s\S]|[^'\\\r\n\f])*(?:'|\\?$|(?=[\r\n\f]))|((?<![\w-])url\(\s*)(?:"((?:\\[\s\S]|[^"\\\r\n\f])*)"|'((?:\\[\s\S]|[^'\\\r\n\f])*)'|([^\s"'()]+))\s*\)/gi

/** Decode as HTML does, tracking offsets so edits can preserve the source spelling. */
function decodeCssAttribute(text: string) {
  const offsets: { end: number; shift: number }[] = []
  let value = ''
  let decoded = ''
  let end = 0
  const decoder = new EntityDecoder(htmlDecodeTree, (cp) => {
    value += String.fromCodePoint(cp)
  })
  for (let scan = 0; ;) {
    const amp = text.indexOf('&', scan)
    if (amp === -1) break
    value = ''
    decoder.startEntity(DecodingMode.Attribute)
    const written = decoder.write(text, amp + 1)
    const consumed = written === -1 ? decoder.end() : written
    scan = amp + Math.max(1, consumed)
    if (!consumed) continue
    decoded += text.slice(end, amp) + value
    end = scan
    offsets.push({ end: decoded.length, shift: end - decoded.length })
  }
  return { decoded: decoded + text.slice(end), offsets }
}

function mapCssAssetUrls(text: string, map: (url: string) => string, attribute = false): string {
  const { decoded, offsets } =
    attribute && text.includes('&') ? decodeCssAttribute(text) : { decoded: text, offsets: [] }
  let offset = 0
  function sourceAt(index: number): number {
    while (offsets[offset] && offsets[offset]!.end <= index) offset++
    return index + (offsets[offset - 1]?.shift ?? 0)
  }
  let end = 0
  let result = ''
  for (const match of decoded.matchAll(CSS_TOKEN)) {
    const [, prefix, double, single, bare] = match
    if (!prefix) continue
    const url = (double ?? single ?? bare)!
    const next = map(url)
    if (next === url) continue
    const start = match.index + prefix.length + (bare === undefined ? 1 : 0)
    const sourceStart = sourceAt(start)
    const delta = next.length - url.length
    /* The only edits are prefixing or unprefixing a URL. Keep its original
       spelling and any attribute escapes in the path or query. */
    result += text.slice(end, sourceStart) + next.slice(0, Math.max(0, delta))
    end = sourceAt(start + Math.max(0, -delta))
  }
  return result ? result + text.slice(end) : text
}

function mapAssetUrls(html: string, map: (url: string) => string, standalone: boolean): string {
  if (!html.includes('/a/') || (!standalone && !/<base\s/i.test(html))) return html
  let hasBase = false
  let style = false
  let end = 0
  let result = ''
  for (const token of htmlTokens(html)) {
    const text = html.slice(token.start, token.end)
    let mapped = text
    if (token.kind === 'tag') {
      style = token.name === 'style' && !token.closing
      if (!token.closing && (token.name === 'base' || text.includes('/a/'))) {
        mapped = text.replace(ATTRIBUTE, (match, name: string, double, single, bare) => {
          const attr = name.toLowerCase()
          const value: string = double ?? single ?? bare
          if (token.name === 'base') {
            if (attr === 'href') hasBase = true
            return match
          }
          let next = value
          if (URL_ATTRIBUTES.has(attr)) next = value.replace(/\S(?:.*\S)?/s, map)
          else if (attr === 'style') next = mapCssAssetUrls(value, map, true)
          else if (attr === 'srcset')
            next = value.replace(/(^|,)\s*([^\s,]+)/g, (entry, _, url) => entry.replace(url, map(url)))
          if (next === value) return match
          const start = match.length - value.length - (bare === undefined ? 1 : 0)
          return match.slice(0, start) + next + match.slice(start + value.length)
        })
      }
    } else if (token.kind === 'text' && token.raw && style && text.includes('/a/')) {
      mapped = mapCssAssetUrls(text, map)
    }
    if (mapped !== text) {
      result += html.slice(end, token.start) + mapped
      end = token.end
    }
  }
  return end && (hasBase || standalone) ? result + html.slice(end) : html
}

/** A frame's explicit base still governs website resources. Bind Doop's file paths
 * to the viewer's origin for rendering, or for an HTML file opening on its own. */
export function resolveFrameAssetUrls(html: string, origin: string, standalone = false): string {
  return mapAssetUrls(html, (url) => (isFrameAssetPath(url) ? origin + url : url), standalone)
}

/** Drop render-time origin prefixes when the canvas saves the live document. */
export function portableFrameAssetUrls(html: string, origin: string): string {
  return mapAssetUrls(
    html,
    (url) => {
      const path = url.slice(origin.length)
      return url.startsWith(origin) && isFrameAssetPath(path) ? path : url
    },
    false,
  )
}
