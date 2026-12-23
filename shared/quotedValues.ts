import { DOOP_ATTR } from './doopAttrs.ts'

/** Attribute values as they stand in markup, for passes over its text (shared/attrAngles.ts,
 *  shared/slotKeys.ts) that change nothing else of it. */

const isSpace = (code: number) => code === 32 || code === 9 || code === 10 || code === 12 || code === 13

export interface QuotedValue {
  /** the tag it is in, and its attribute, both in ASCII lowercase */
  tag: string
  name: string
  /** the value, between its quotes */
  start: number
  end: number
}

/** Every quoted attribute value of the start tag from `start` to `end`. */
export function* valuesInTag(html: string, tag: string, start: number, end: number): Generator<QuotedValue> {
  let value = false
  let nameStart = -1
  let nameEnd = -1
  let inName = false
  /* the tokenizer's rule (shared/htmlTokens.ts): a quote opens a value only right after `=` */
  for (let i = start + 1 + tag.length; i < end - 1; i++) {
    const code = html.charCodeAt(i)
    if (value && (code === 34 || code === 39)) {
      const close = html.indexOf(html[i]!, i + 1)
      if (close === -1 || close >= end) return
      yield { tag, name: html.slice(nameStart, nameEnd).toLowerCase(), start: i + 1, end: close }
      i = close
      value = false
      inName = false
    } else if (code === 61 /* = */ || isSpace(code)) {
      if (inName) nameEnd = i
      inName = false
      if (code === 61) value = true
    } else {
      value = false
      if (!inName) nameStart = i
      inName = true
    }
  }
}

/** The attributes the component engine keeps markup in, as JSON: an instance's overrides on its
 *  root, and a `<doop-use>`'s in a template, a slot or a frame at rest. */
export const holdsOverrides = (value: QuotedValue) =>
  value.name === DOOP_ATTR.overrides || (value.tag === 'doop-use' && value.name === 'overrides')

const ENTITIES: Record<string, string> = {
  amp: '&',
  quot: '"',
  lt: '<',
  gt: '>',
  nbsp: '\u00a0',
  apos: "'",
  '#39': "'",
}
const KNOWN_ENTITY = /&(amp|quot|lt|gt|nbsp|apos|#39);/g
const OTHER_AMPERSAND = /&(?!(?:amp|quot|lt|gt|nbsp|apos|#39);)/

/** What a value says, or undefined where it has a reference no serializer writes. */
export function readValue(raw: string): string | undefined {
  if (OTHER_AMPERSAND.test(raw)) return undefined
  return raw.replace(KNOWN_ENTITY, (_, name: string) => ENTITIES[name]!)
}

/** The value as parse5 8.0 escaped it, `<` and `>` as they are. */
export function writeValue(text: string, quote: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/\u00a0/g, '&nbsp;')
    .replace(quote === '"' ? /"/g : /'/g, quote === '"' ? '&quot;' : '&#39;')
}
