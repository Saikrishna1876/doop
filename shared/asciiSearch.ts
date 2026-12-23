/**
 * Case-insensitive search for an ASCII needle (a tag name such as `<doop-use`), run on the
 * string itself. Searching a lowercased copy instead gives offsets into a different string:
 * "İ" (U+0130) lowercases to two code units, so every offset after one points a character
 * past the match in the original, and a Turkish frame stopped expanding its instances there.
 *
 * Every frame read from storage is searched for its references, so the search is a regular
 * expression, run natively, rather than a loop over the characters in script.
 */

/* the pattern of each needle, built once: the needles are the few tag names written at the
   call sites. `i` without `u` matches an ASCII letter in either case, never "ſ" (for s) or the
   Kelvin sign (for k) */
const searches = new Map<string, RegExp>()

function searchFor(needle: string): RegExp {
  let search = searches.get(needle)
  if (!search) {
    search = new RegExp(needle.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'), 'gi')
    searches.set(needle, search)
  }
  return search
}

/** `needle` must be lowercase ASCII. */
export function indexOfAscii(haystack: string, needle: string, from = 0): number {
  const search = searchFor(needle)
  search.lastIndex = Math.max(0, from)
  return search.exec(haystack)?.index ?? -1
}

/** `needle` must be lowercase ASCII. A regular expression only reads forwards: the last match
 *  that starts at or before `from` is kept. */
export function lastIndexOfAscii(haystack: string, needle: string, from = haystack.length): number {
  const search = searchFor(needle)
  const last = Math.min(from, haystack.length - needle.length)
  let found = -1
  search.lastIndex = 0
  for (let match = search.exec(haystack); match && match.index <= last; match = search.exec(haystack)) {
    found = match.index
    /* the next match may start inside this one */
    search.lastIndex = found + 1
  }
  return found
}
