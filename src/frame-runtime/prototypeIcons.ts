import type { PrototypeIcons } from './protocol'

/* A live edit supersedes any icons still arriving for the old document. */
let receiving: MessagePort | undefined

export function prepareIcons(doc: Document, sources: PrototypeIcons, port?: MessagePort) {
  receiving?.close()
  receiving = port
  if (!sources.size) return
  const missing = new Set<number>()
  for (const img of doc.querySelectorAll<HTMLImageElement>('img[src]:not([srcset])')) {
    const url = img.getAttribute('src')!
    const src = sources.get(url)
    if (typeof src === 'string') img.src = src
    else if (typeof src === 'number') {
      missing.add(src)
      img.removeAttribute('src')
      img.dataset.protoIcon = String(src)
    }
  }
  /* Skip comments and quoted text such as content: "url(...)". */
  const tokens = /\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\burl\(\s*(['"]?)([^'"()\s]+)\1\s*\)/gi
  function replace(css: string) {
    return css.replace(tokens, (match: string, _quote?: string, url?: string) => {
      if (!url) return match
      const src = sources.get(url)
      if (src === undefined) return match
      if (typeof src === 'string') return `url("${src}")`
      missing.add(src)
      return `var(--doop-icon-${src}, url(""))`
    })
  }
  for (const el of doc.querySelectorAll('[style*="/icons/iconify/"]'))
    el.setAttribute('style', replace(el.getAttribute('style')!))
  for (const style of doc.querySelectorAll('style')) style.textContent = replace(style.textContent ?? '')
  if (!port) return
  port.postMessage(missing)
  port.onmessage = ({ data: { index, src } }: MessageEvent<{ index: number; src: string }>) => {
    if (receiving !== port) return
    document.documentElement.style.setProperty(`--doop-icon-${index}`, `url("${src}")`)
    for (const img of document.querySelectorAll<HTMLImageElement>(`img[data-proto-icon="${index}"]`)) {
      delete img.dataset.protoIcon
      if (!img.hasAttribute('src')) img.src = src
    }
  }
}
