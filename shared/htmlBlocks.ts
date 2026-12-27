import { indexOfAscii } from './asciiSearch.ts'

/**
 * The `<style>`, `<script>`, `<link>` and `<head>` blocks written in a document, found front to back in one
 * pass. As one pattern (`<style[^>]*>[\s\S]*?</style>`) a document with many opening tags and no
 * closing one is read to its end from each of them: 300 KB of `<style ` held the server for 25
 * seconds. Here the first tag or block that never ends settles it for the rest.
 *
 * The text is read as the pattern read it, not as a parser would: a block inside a comment counts,
 * and an opening tag ends at the first `>`.
 */
export interface HtmlBlock {
  start: number
  end: number
  /** the opening tag, `<style …>` */
  tag: string
  /** what is between the tags; empty for a `<link>` */
  body: string
}

type BlockName = 'head' | 'style' | 'script' | 'link'

/** Every block of that name, in order. With `mark`, only those whose opening tag it matches, and
 *  one that it does not match is stepped into rather than over. */
export function* htmlBlocks(html: string, name: BlockName, mark?: RegExp): Generator<HtmlBlock> {
  const open = `<${name}`
  const close = `</${name}>`
  for (let start = indexOfAscii(html, open); start !== -1;) {
    let next = start + open.length
    if (!/\w/.test(html[next] ?? '')) {
      const tagEnd = html.indexOf('>', next) + 1
      if (!tagEnd) return
      next = tagEnd
      const tag = html.slice(start, tagEnd)
      if (!mark || mark.test(tag)) {
        const closeAt = name === 'link' ? tagEnd : indexOfAscii(html, close, tagEnd)
        if (closeAt === -1) return
        next = name === 'link' ? tagEnd : closeAt + close.length
        yield { start, end: next, tag, body: html.slice(tagEnd, closeAt) }
      }
    }
    start = indexOfAscii(html, open, next)
  }
}

export function firstBlock(html: string, name: BlockName, mark?: RegExp): HtmlBlock | undefined {
  for (const block of htmlBlocks(html, name, mark)) return block
  return undefined
}

/** The document without one of its blocks. */
export function withoutBlock(html: string, block: HtmlBlock | undefined): string {
  return block ? html.slice(0, block.start) + html.slice(block.end) : html
}

/** The document without the blocks `mark` matches: all of them, or those `drop` says. With
 *  `line`, the newline after each goes too. The input itself when none does. */
export function withoutBlocks(
  html: string,
  name: BlockName,
  mark: RegExp,
  { line = false, drop = () => true }: { line?: boolean; drop?: (block: HtmlBlock) => boolean } = {},
): string {
  let out = ''
  let from = 0
  for (const block of htmlBlocks(html, name, mark)) {
    if (!drop(block)) continue
    out += html.slice(from, block.start)
    from = line && html[block.end] === '\n' ? block.end + 1 : block.end
  }
  return from ? out + html.slice(from) : html
}
