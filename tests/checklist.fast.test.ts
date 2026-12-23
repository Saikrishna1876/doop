import { expect, it } from 'vitest'
import { addInOrder, clickRow } from '../src/hooks/use-checklist'

const rows = ['a', 'b', 'c', 'd', 'e', 'f']
const ids = (picked: { selected: ReadonlySet<string> }) => [...picked.selected].sort()

it('toggles one row on a plain click', () => {
  expect(ids(clickRow(new Set(), rows, 'c', null))).toEqual(['c'])
  expect(ids(clickRow(new Set(['c']), rows, 'c', null))).toEqual([])
})

it('checks every row between the last click and a shift-click, either way up', () => {
  expect(ids(clickRow(new Set(['b']), rows, 'e', 'b'))).toEqual(['b', 'c', 'd', 'e'])
  expect(ids(clickRow(new Set(['e']), rows, 'b', 'e'))).toEqual(['b', 'c', 'd', 'e'])
})

it('unchecks the range when the shift-clicked row was checked', () => {
  const picked = clickRow(new Set(rows), rows, 'b', 'e')
  expect(ids(picked)).toEqual(['a', 'f'])
  expect(picked.capped).toBe(false)
})

it('treats a shift-click with no earlier click, or one on a row gone from the list, as a plain click', () => {
  expect(ids(clickRow(new Set(), rows, 'c', null))).toEqual(['c'])
  expect(ids(clickRow(new Set(), rows, 'c', 'filtered-out'))).toEqual(['c'])
})

it('stops a range at the limit, keeping the rows nearest the last click, and says so', () => {
  const down = clickRow(new Set(['a']), rows, 'f', 'b', 3)
  expect(ids(down)).toEqual(['a', 'b', 'c'])
  expect(down.capped).toBe(true)
  const up = clickRow(new Set(), rows, 'a', 'f', 3)
  expect(ids(up)).toEqual(['d', 'e', 'f'])
  expect(up.capped).toBe(true)
  /* a range that fits is not capped, even when it lands on the limit */
  expect(clickRow(new Set(), rows, 'c', 'a', 3).capped).toBe(false)
})

it('lets a single click go past the limit, for the count to turn red', () => {
  const picked = clickRow(new Set(['a', 'b', 'c']), rows, 'f', null, 3)
  expect(ids(picked)).toEqual(['a', 'b', 'c', 'f'])
  expect(picked.capped).toBe(false)
})

it('adds a batch in order up to the limit, skipping rows already checked', () => {
  expect(addInOrder(new Set(['b']), rows, 3)).toEqual({ selected: new Set(['b', 'a', 'c']), capped: true })
  expect(addInOrder(new Set(['b']), ['b', 'c'], 3)).toEqual({ selected: new Set(['b', 'c']), capped: false })
})
