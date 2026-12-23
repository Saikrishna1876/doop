/** A workspace or a folder inside it, besides the three fixed Home views. */
export type HomeScope = 'all' | 'mine' | 'shared' | `ws:${string}`

export function isHomeScope(value: unknown): value is HomeScope {
  return (
    value === 'all' ||
    value === 'mine' ||
    value === 'shared' ||
    (typeof value === 'string' && /^ws:[\w-]+(?:\/[\w-]+)?$/.test(value))
  )
}
