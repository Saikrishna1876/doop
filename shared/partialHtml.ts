import { indexOfAscii, lastIndexOfAscii } from './asciiSearch.ts'

/** Make partially-revealed HTML paint sensibly: a frame mid-stream or mid-playback, as the room
 *  sends it and as a browser that reads it from the canvas's actor shows it (src/lib/actorReads.ts). */
export function healPartialHtml(html: string): string {
  // drop a trailing half-written tag: "<div cla"
  const lastOpen = html.lastIndexOf('<')
  if (lastOpen > html.lastIndexOf('>')) html = html.slice(0, lastOpen)
  // drop an unclosed <script> entirely — never run half-written JS
  const scriptAt = lastIndexOfAscii(html, '<script')
  if (scriptAt !== -1 && indexOfAscii(html, '</script', scriptAt) === -1) html = html.slice(0, scriptAt)
  // close an unclosed <style> so everything after it renders
  const styleAt = lastIndexOfAscii(html, '<style')
  if (styleAt !== -1 && indexOfAscii(html, '</style', styleAt) === -1) html += '</style>'
  return html
}
