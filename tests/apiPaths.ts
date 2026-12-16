import { readFileSync } from 'node:fs'

/* The paths the browser's request helper is called with, read out of the source: every string
   or template literal that starts with `/api/`. An interpolated value that is a whole path segment
   (`/${id}/`) becomes `segment`; any other interpolation (a query string built beside the path)
   is left out, as is everything from the `?`. No parser: TypeScript 7 ships no compiler API, and a
   literal that starts with `/api/` is easy to find by hand. */

/** A literal's text and interpolations, in order. */
type Part = { text: string } | { expression: true }

/** Every `/api/…` path literal in the file, with `segment` in place of each interpolated segment. */
export function apiPathsIn(file: string, segment: string): string[] {
  const source = readFileSync(file, 'utf8')
  const paths: string[] = []
  for (let at = 0; at < source.length; at++) {
    const quote = source[at]
    if ((quote !== '`' && quote !== "'" && quote !== '"') || !source.startsWith('/api/', at + 1)) continue
    const { parts, end } = quote === '`' ? templateParts(source, at + 1) : plainParts(source, at + 1, quote)
    paths.push(pathOf(parts, segment))
    at = end
  }
  return paths
}

function plainParts(source: string, start: number, quote: string): { parts: Part[]; end: number } {
  const end = source.indexOf(quote, start)
  return { parts: [{ text: source.slice(start, end) }], end }
}

/** The parts of the template literal whose text starts at `start` (just past its backtick). */
function templateParts(source: string, start: number): { parts: Part[]; end: number } {
  const parts: Part[] = []
  let text = ''
  let at = start
  while (at < source.length && source[at] !== '`') {
    if (source.startsWith('${', at)) {
      parts.push({ text }, { expression: true })
      text = ''
      at = expressionEnd(source, at + 2)
    } else {
      text += source[at]
      at++
    }
  }
  parts.push({ text })
  return { parts, end: at }
}

/** The index just past the `}` closing the interpolation whose expression starts at `start`. */
function expressionEnd(source: string, start: number): number {
  let depth = 1
  let at = start
  while (at < source.length && depth > 0) {
    const char = source[at]
    if (char === '`') at = templateParts(source, at + 1).end
    else if (char === "'" || char === '"') at = source.indexOf(char, at + 1)
    else if (char === '{') depth++
    else if (char === '}') depth--
    at++
  }
  return at
}

function pathOf(parts: Part[], segment: string): string {
  let path = ''
  parts.forEach((part, index) => {
    if ('text' in part) path += part.text
    else if (isWholeSegment(path, parts[index + 1])) path += segment
  })
  return path.split('?', 1)[0]!
}

/** An interpolation right after a `/`, with the segment ending right after it. */
function isWholeSegment(before: string, next: Part | undefined): boolean {
  if (before.includes('?') || !before.endsWith('/')) return false
  return !next || !('text' in next) || next.text === '' || next.text.startsWith('/') || next.text.startsWith('?')
}
