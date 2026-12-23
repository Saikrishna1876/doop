import { describe, expect, it } from 'vitest'
import { withoutNul } from '../shared/nulBytes.ts'

describe('withoutNul', () => {
  it('takes U+0000 out of strings at any depth', () => {
    const cleaned = withoutNul({ html: '<p>a\u0000b</p>', patch: { name: '\u0000N' }, list: ['x\u0000', 1, null] })
    expect(cleaned).toEqual({ html: '<p>ab</p>', patch: { name: 'N' }, list: ['x', 1, null] })
  })

  it('hands back the same value when there is nothing to take out', () => {
    const command = { html: '<p>ab</p>', patch: { name: 'N' }, list: ['x', 1, null], at: new Date(0) }
    expect(withoutNul(command)).toBe(command)
    expect(withoutNul('plain')).toBe('plain')
  })

  it('copies only what it changes and leaves the original alone', () => {
    const kept = { name: 'N' }
    const command = { html: 'a\u0000', kept }
    const cleaned = withoutNul(command)
    expect(cleaned.kept).toBe(kept)
    expect(command.html).toBe('a\u0000')
  })

  it('does not reach into what is not a plain object', () => {
    const bytes = Buffer.from([0, 1])
    const map = new Map([['k', '\u0000']])
    expect(withoutNul({ bytes, map })).toEqual({ bytes, map })
    expect(map.get('k')).toBe('\u0000')
  })
})
