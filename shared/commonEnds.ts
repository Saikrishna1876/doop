/* What two versions of a document have in common at either end, compared a block at a time,
   which the engine does as fast as it can read memory: most writes leave most of a frame be. */
const BLOCK = 16 * 1024

/** How many characters two strings share from their start. */
export function sharedStart(a: string, b: string): number {
  const length = Math.min(a.length, b.length)
  let at = 0
  while (at + BLOCK <= length && a.slice(at, at + BLOCK) === b.slice(at, at + BLOCK)) at += BLOCK
  while (at < length && a.charCodeAt(at) === b.charCodeAt(at)) at++
  return at
}

/** How many characters two strings share at their end, `limit` at most. */
export function sharedEnd(a: string, b: string, limit: number): number {
  let shared = 0
  const block = (text: string) => text.slice(text.length - shared - BLOCK, text.length - shared)
  while (shared + BLOCK <= limit && block(a) === block(b)) shared += BLOCK
  while (shared < limit && a.charCodeAt(a.length - 1 - shared) === b.charCodeAt(b.length - 1 - shared)) shared++
  return shared
}
