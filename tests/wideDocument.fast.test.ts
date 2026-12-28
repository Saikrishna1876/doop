import { expect, it } from 'vitest'
import { findAllMarked } from '../shared/componentEngine.ts'
import { pushAll } from '../shared/pushAll.ts'

it('walks an element with more children than a call takes arguments', () => {
  const list = [0]
  const items = Array.from({ length: 300_000 }, (_, n) => n)
  expect(() => list.push(...items)).toThrow(RangeError)
  pushAll(list, items)
  expect(list).toHaveLength(300_001)
  expect(findAllMarked('<i></i>'.repeat(150_000) + '<b data-mark="1"></b>', 'data-mark')).toHaveLength(1)
})
