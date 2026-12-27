import type { PrototypeIcons } from '../frame-runtime/protocol'
import { postToFrame } from './frameBridge'

/* Sandboxed screens don't always share an HTTP cache. Keep Doop's public
   icons for one play, including requests still in flight. Never fetch an
   arbitrary URL from the design in the parent's browsing context. */
const ICON = /https?:\/\/[\w.:-]+\/icons\/iconify\/[a-z0-9-]+\/[a-z0-9-]+\.svg(?:\?[\w%&=,.;-]+)?(?=["'\s)])/g

export function createScreenSender() {
  const icons = new Map<string, string | Promise<string | null>>()

  async function load(url: string) {
    const hit = icons.get(url)
    if (hit) return hit
    const pending = fetch(url, { credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(10000) })
      .then(async (res) => {
        if (!res.ok || !res.headers.get('content-type')?.startsWith('image/svg+xml')) return null
        return `data:image/svg+xml,${encodeURIComponent(await res.text())}`
      })
      .catch(() => null)
    icons.set(url, pending)
    if (icons.size > 128) icons.delete(icons.keys().next().value!)
    const src = await pending
    if (icons.get(url) === pending) {
      if (src) icons.set(url, src)
      else icons.delete(url)
    }
    return src
  }

  return (win: Window | null | undefined, html: string) => {
    /* Hits travel with the HTML. Only fetch misses the parsed document
       actually uses, and deliver them on this render's port. */
    const sources: PrototypeIcons = new Map()
    let channel: MessageChannel | undefined
    if (html.includes('/icons/iconify/')) {
      for (const [raw] of html.matchAll(ICON)) {
        const url = raw.replaceAll('&amp;', '&')
        if (!url.startsWith(location.origin + '/') || sources.has(url)) continue
        const icon = icons.get(url)
        if (typeof icon === 'string') sources.set(url, icon)
        else {
          channel ??= new MessageChannel()
          sources.set(url, sources.size)
        }
        if (sources.size === 64) break
      }
    }
    if (channel) {
      const port = channel.port1
      port.onmessage = ({ data }) => {
        port.onmessage = null
        if (!(data instanceof Set)) return
        for (const [url, index] of sources) {
          if (typeof index === 'number' && data.has(index)) {
            void load(url).then((src) => port.postMessage({ index, src: src ?? url }))
          }
        }
      }
    }
    postToFrame(win, { type: 'doop:html', html, reqId: 'proto', icons: sources }, channel ? [channel.port2] : undefined)
    return () => channel?.port1.close()
  }
}
