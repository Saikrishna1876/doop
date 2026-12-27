import { postToFrame } from './frameBridge'

/* Sandboxed screens don't always share an HTTP cache. Keep Doop's public
   icons for one play, including requests still in flight. Never fetch an
   arbitrary URL from the design in the parent's browsing context. */
const ICON = /https?:\/\/[\w.:-]+\/icons\/iconify\/[a-z0-9-]+\/[a-z0-9-]+\.svg(?:\?[\w%&=,.;-]+)?(?=["'\s)])/g

export function createScreenSender() {
  const icons = new Map<string, Blob | Promise<Blob | null>>()

  async function load(url: string) {
    const hit = icons.get(url)
    if (hit) return hit
    const pending = fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000) })
      .then((res) => (res.ok && res.headers.get('content-type')?.startsWith('image/svg+xml') ? res.blob() : null))
      .catch(() => null)
    icons.set(url, pending)
    if (icons.size > 128) icons.delete(icons.keys().next().value!)
    const blob = await pending
    if (icons.get(url) === pending) {
      if (blob) icons.set(url, blob)
      else icons.delete(url)
    }
    return blob
  }

  return (win: Window | null | undefined, html: string) => {
    /* Hits travel with the HTML. Only fetch misses the parsed document
       actually uses, and deliver them on this render's port. */
    const sources = new Map<string, Blob | null>()
    let channel: MessageChannel | undefined
    if (html.includes('/icons/iconify/')) {
      for (const [raw] of html.matchAll(ICON)) {
        const url = raw.replaceAll('&amp;', '&')
        if (!url.startsWith(location.origin + '/') || sources.has(url)) continue
        const icon = icons.get(url)
        if (!(icon instanceof Blob)) channel ??= new MessageChannel()
        sources.set(url, icon instanceof Blob ? icon : null)
        if (sources.size === 64) break
      }
    }
    if (channel) {
      const port = channel.port1
      port.onmessage = ({ data }) => {
        port.onmessage = null
        if (!(data instanceof Set)) return
        for (const [url, blob] of sources) {
          if (!blob && data.has(url)) void load(url).then((blob) => port.postMessage({ url, blob }))
        }
      }
    }
    postToFrame(win, { type: 'doop:html', html, reqId: 'proto', icons: sources }, channel ? [channel.port2] : undefined)
    return () => channel?.port1.close()
  }
}
