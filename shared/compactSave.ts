import { sharedEnd, sharedStart } from './commonEnds.ts'
import { mixedDocument, writtenOut, type MappedText, type ReferenceSpan } from './frameMap.ts'

/**
 * A browser's save of a frame it was sent as its source with the places of its references
 * (`GET …/frame-views`): the document goes up with every instance the edit left alone as its
 * reference, and what the server made of it comes back as one replacement. The server writes
 * the references out again first, so the save is of the very document the browser holds. Where
 * that comes to another document (the frame, or a component it shows, is another by now) it
 * refuses with `SEND_WHOLE`, before anything is written, and the browser sends the document itself.
 */
export interface CompactSave {
  html: string
  /** what tells the document it stands for from any other */
  compact: { length: number; checksum: number }
}

export const SEND_WHOLE = 'send_whole'

export function compactSave(held: MappedText, html: string): CompactSave | undefined {
  const mixed = mixedDocument(held, html)
  return mixed?.kept.length
    ? { html: mixed.html, compact: { length: html.length, checksum: checksum(html) } }
    : undefined
}

/** The document a compact save stands for, or undefined when `map` does not tell. Its length
 *  alone would not say: a component can come to render something else just as long. */
export function savedDocument(map: MappedText, { html, compact }: CompactSave): string | undefined {
  const document = writtenOut(map, html)
  return document.length === compact.length && checksum(document) === compact.checksum ? document : undefined
}

/** 53 bits of a text, to tell it from another by accident only: nothing is kept safe by it. Both
 *  sides work it out while someone waits, about a millisecond for a million characters. */
function checksum(text: string): number {
  let low = 0xdeadbeef
  let high = 0x41c6ce57
  for (let at = 0; at < text.length; at++) {
    const unit = text.charCodeAt(at)
    low = Math.imul(low ^ unit, 2654435761)
    high = Math.imul(high ^ unit, 1597334677)
  }
  return (high >>> 11) * 2 ** 32 + (low >>> 0)
}

/** The one replacement that makes a document another. */
export interface HtmlEdit {
  start: number
  end: number
  text: string
}

export function htmlEdit(before: string, after: string): HtmlEdit {
  const start = sharedStart(before, after)
  const same = sharedEnd(before, after, Math.min(before.length, after.length) - start)
  return { start, end: before.length - same, text: after.slice(start, after.length - same) }
}

export function editedHtml(html: string, { start, end, text }: HtmlEdit): string {
  return html.slice(0, start) + text + html.slice(end)
}

/** Where a map's references stand, as numbers to send: for each, the text before it, its own
 *  length and that of what it renders. */
export function packSpans(spans: readonly ReferenceSpan[]): number[] {
  let from = 0
  return spans.flatMap(({ start, end, viewStart, viewEnd }) => {
    const gap = start - from
    from = end
    return [gap, end - start, viewEnd - viewStart]
  })
}

export function unpackSpans(packed: readonly number[]): ReferenceSpan[] {
  const spans: ReferenceSpan[] = []
  let end = 0
  let viewEnd = 0
  for (let at = 0; at < packed.length; at += 3) {
    const [gap = 0, reference = 0, view = 0] = packed.slice(at, at + 3)
    const start = end + gap
    const viewStart = viewEnd + gap
    end = start + reference
    viewEnd = viewStart + view
    spans.push({ start, end, viewStart, viewEnd })
  }
  return spans
}
