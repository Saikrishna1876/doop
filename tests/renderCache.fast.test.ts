import { expect, it, vi } from 'vitest'
import { RenderCache } from '../shared/renderCache.ts'

it('bounds view bytes and entries independently, refreshing recency on hit', () => {
  const cache = new RenderCache(12, 2)
  const [a, b, c] = [Symbol(), Symbol(), Symbol()] as const
  const miss = vi.fn(() => 'new')
  expect(cache.read(a, () => 'AA')).toBe('AA')
  cache.read(b, () => '')
  expect(cache.read(b, miss)).toBe('')
  expect(cache.read(a, miss)).toBe('AA')
  cache.read(c, () => 'CC')
  expect(cache.read(a, miss)).toBe('AA')
  expect(cache.read(b, miss)).toBe('new')
  expect(miss).toHaveBeenCalledOnce()
  expect(cache.read(c, () => 'four')).toBe('four')
  expect(cache.read(b, () => 'B')).toBe('B')
  cache.delete(c)
  expect(cache.read(c, () => 'CC')).toBe('CC')
})

it('a failed or oversized render never replaces another cached view or poisons retry', () => {
  const cache = new RenderCache(4, 1)
  const a = Symbol(),
    b = Symbol()
  cache.read(a, () => '🦀')
  expect(cache.read(b, () => '🦀!')).toBe('🦀!')
  expect(() =>
    cache.read(b, () => {
      throw new Error('failed')
    }),
  ).toThrow('failed')
  expect(cache.read(a, () => 'X')).toBe('🦀')
  expect(cache.read(b, () => 'OK')).toBe('OK')
})
