/**
 * U+0000 has no place in what Doop stores: Postgres refuses it in text (`invalid byte sequence for
 * encoding "UTF8": 0x00`), so a frame holding one failed every save and lived in memory alone until a
 * restart dropped it, and an HTML parser discards it anyway. A model now and then writes one into a
 * tool call's JSON (`\u0000`).
 */
const NUL = '\u0000'

/** `value` with every U+0000 taken out of its strings, to any depth of plain objects and arrays.
 *  The same value back, not a copy, when there was none to take out. */
export function withoutNul<T>(value: T): T {
  if (typeof value === 'string') return (value.includes(NUL) ? value.replaceAll(NUL, '') : value) as T
  if (Array.isArray(value)) {
    const cleaned = value.map((item: unknown) => withoutNul(item))
    return (cleaned.some((item, index) => item !== value[index]) ? cleaned : value) as T
  }
  if (!isPlainObject(value)) return value
  let cleaned: Record<string, unknown> | undefined
  for (const [key, item] of Object.entries(value)) {
    const next = withoutNul(item)
    if (next !== item) (cleaned ??= { ...value })[key] = next
  }
  return (cleaned ?? value) as T
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) return false
  const proto: unknown = Object.getPrototypeOf(value)
  return proto === Object.prototype || proto === null
}
