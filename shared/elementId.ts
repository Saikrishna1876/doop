/**
 * The one way anything outside a frame refers to an element inside it: a
 * `data-doop-id` attribute stamped onto the element the first time something
 * needs to point at it (a comment, an element link). It lives in the frame's
 * HTML, so it travels with the element through moves, re-orders and copies,
 * where a positional CSS path (`main > div:nth-of-type(2)`) would break.
 * Agents are told to keep every `data-doop-*` attribute when they rewrite
 * markup; an element that lost its id is simply stamped again next time.
 */

import { DOOP_ATTR } from './doopAttrs.ts'

/** A selector is free text in a public URL: long enough for any real one. */
export const MAX_LAYER_SELECTOR_CHARS = 500

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789'
const ID_LENGTH = 6

/** `[a-z0-9]{6}`: short enough to read in a URL, 2 billion combinations. */
export function isElementId(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9]{6}$/.test(value)
}

let draws = 0

/** How many ids and part keys were made up so far. Work that adds to them gives another result
 *  when it is done again. */
export function idsMadeUp(): number {
  return draws
}

/** Fill `bytes` with random ones: the command's id stream while one is open (`withIdStream`),
 *  the platform's cryptographic source otherwise. */
export function randomBytes(bytes: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  draws++
  if (stream) stream(bytes)
  else crypto.getRandomValues(bytes)
  return bytes
}

/** `length` characters of `alphabet`, drawn by `fill` (cryptographically random by default). */
export function randomId(
  length: number,
  alphabet: string,
  fill: (bytes: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer> = (bytes) => crypto.getRandomValues(bytes),
): string {
  let id = ''
  for (const byte of fill(new Uint8Array(length))) id += alphabet[byte % alphabet.length]
  return id
}

/** An element id (`isElementId`), drawn from the command's id stream while one is open. */
export function newElementId(): string {
  return randomId(ID_LENGTH, ID_ALPHABET, randomBytes)
}

/** nanoid's alphabet: the server's frame ids are `nanoid(10)` of it. */
export const FRAME_ID_ALPHABET = 'useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict'

/* The id stream of the command in progress: element ids and part keys a command mints are drawn
   from it, so two hosts given the same seed mint the same ones in the same order. */
type Stream = ((bytes: Uint8Array) => void) | undefined
let stream: Stream

/** Run `work` with `next` as the id stream, the one open around it put back when it ends. */
function swapStream<T>(next: Stream, work: () => T): T {
  const outer = stream
  stream = next
  try {
    return work()
  } finally {
    stream = outer
  }
}

/**
 * Run `work` with the element ids and part keys it mints drawn from a stream seeded by `seed`
 * (shared/componentCommands.ts `CommandIds.seed`, which the server mints at random for each
 * command): the same seed gives the same ids in the same order on every host. Without a seed,
 * or outside, they are drawn from the cryptographic source as always. A stream open around
 * this one is put back when it ends.
 */
export function withIdStream<T>(seed: string | undefined, work: () => T): T {
  if (seed === undefined) return work()
  return swapStream(seededBytes(seed), work)
}

/**
 * Run `work` with no id stream open: whatever it mints comes from the cryptographic source and
 * draws nothing from the stream of a command in progress. Reading a stored frame and working out
 * its stored form run so (shared/frameWake.ts `wakingHtml`, shared/frameRest.ts `restingHtml`):
 * the server does both outside any command (reading a page into memory, saving a row), a canvas
 * actor inside one, and a host that moved the command's stream along there would mint every id
 * after it apart from the other.
 */
export function withoutIdStream<T>(work: () => T): T {
  return swapStream(undefined, work)
}

/** A seed for `withIdStream`: 16 random characters. */
export function newIdSeed(): string {
  return randomId(16, FRAME_ID_ALPHABET)
}

/* xmur3 to seed, sfc32 to draw: small, fast, well spread. The seed is random, so the ids are
   as unpredictable as the seed; nothing here needs to be cryptographic beyond that. */
function seededBytes(seed: string): (bytes: Uint8Array) => void {
  let h = 1779033703 ^ seed.length
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353)
    h = (h << 13) | (h >>> 19)
  }
  const next = () => {
    h = Math.imul(h ^ (h >>> 16), 2246822507)
    h = Math.imul(h ^ (h >>> 13), 3266489909)
    return (h ^= h >>> 16) >>> 0
  }
  let a = next()
  let b = next()
  let c = next()
  let d = next()
  return (bytes) => {
    for (let at = 0; at < bytes.length; at++) {
      a >>>= 0
      b >>>= 0
      c >>>= 0
      d >>>= 0
      let t = (a + b) | 0
      a = b ^ (b >>> 9)
      b = (c + (c << 3)) | 0
      c = (c << 21) | (c >>> 11)
      d = (d + 1) | 0
      t = (t + d) | 0
      c = (c + t) | 0
      bytes[at] = (t >>> 0) & 0xff
    }
  }
}

/** The CSS selector that finds a stamped element in a live document. */
export function elementIdSelector(id: string): string {
  return `[${DOOP_ATTR.id}="${id}"]`
}

/** The id an element-id selector names, or null for any other selector. */
export function elementIdOf(selector: string): string | null {
  const match = new RegExp(`^\\[${DOOP_ATTR.id}="([a-z0-9]{6})"\\]$`).exec(selector)
  return match?.[1] ?? null
}
