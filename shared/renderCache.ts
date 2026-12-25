/** Bound both small entries and the worst-case UTF-16 size of retained
 * strings. Keys must be opaque tokens, never frames or render inputs. */
export class RenderCache<Key extends symbol | string = symbol> {
  private readonly entries = new Map<Key, string>()
  private units = 0

  private readonly maxBytes: number
  private readonly maxEntries: number

  constructor(maxBytes: number, maxEntries: number) {
    this.maxBytes = maxBytes
    this.maxEntries = maxEntries
  }

  delete(key: Key) {
    const html = this.entries.get(key)
    if (html === undefined) return
    this.entries.delete(key)
    this.units -= html.length
  }

  has(key: Key) {
    return this.entries.has(key)
  }

  get(key: Key) {
    const hit = this.entries.get(key)
    if (hit !== undefined) {
      this.entries.delete(key)
      this.entries.set(key, hit)
      return hit
    }
    return undefined
  }

  read(key: Key, render: () => string) {
    const hit = this.get(key)
    if (hit !== undefined) return hit
    const html = render()
    if (this.maxEntries < 1 || html.length * 2 > this.maxBytes) return html
    while (this.entries.size >= this.maxEntries || (this.units + html.length) * 2 > this.maxBytes)
      this.delete(this.entries.keys().next().value!)
    this.entries.set(key, html)
    this.units += html.length
    return html
  }
}
