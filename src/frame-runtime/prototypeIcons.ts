/* A live edit supersedes any icons still arriving for the old document. */
let receiving: MessagePort | undefined
const objects: string[] = []

function source(blob: Blob) {
  const url = URL.createObjectURL(blob)
  objects.push(url)
  return url
}

export function prepareIcons(doc: Document, icons: Map<string, Blob | null>, port?: MessagePort) {
  receiving?.close()
  receiving = port
  for (const url of objects) URL.revokeObjectURL(url)
  objects.length = 0
  if (!icons.size) return

  const sources = new Map<string, string | number>()
  for (const [url, blob] of icons) sources.set(url, blob ? source(blob) : sources.size)
  const missing = new Set<string>()
  for (const img of doc.querySelectorAll<HTMLImageElement>('img[src]:not([srcset])')) {
    const url = img.getAttribute('src')!
    const src = sources.get(url)
    if (typeof src === 'string') img.src = src
    else if (typeof src === 'number') {
      missing.add(url)
      img.removeAttribute('src')
      img.dataset.protoIcon = String(src)
    }
  }
  function replace(css: string) {
    return css.replace(/url\(\s*(['"]?)([^'"()\s]+)\1\s*\)/gi, (match: string, _quote: string, url: string) => {
      const src = sources.get(url)
      if (src === undefined) return match
      if (typeof src === 'string') return `url("${src}")`
      missing.add(url)
      return `var(--doop-icon-${src}, url(""))`
    })
  }
  for (const el of doc.querySelectorAll('[style]')) el.setAttribute('style', replace(el.getAttribute('style')!))
  for (const style of doc.querySelectorAll('style')) style.textContent = replace(style.textContent ?? '')
  if (!port) return
  port.postMessage(missing)
  port.onmessage = ({ data: { url, blob } }: MessageEvent<{ url: string; blob: Blob | null }>) => {
    const index = sources.get(url)
    if (typeof index !== 'number') return
    const src = blob ? source(blob) : url
    document.documentElement.style.setProperty(`--doop-icon-${index}`, `url("${src}")`)
    for (const img of document.querySelectorAll<HTMLImageElement>(`img[data-proto-icon="${index}"]`)) {
      if (!img.hasAttribute('src')) img.src = src
    }
  }
}
