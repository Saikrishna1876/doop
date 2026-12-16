import { expect, it } from 'vitest'
import { until } from './support/until.ts'

it('resolves with the first truthy value the check returns, sync or async', async () => {
  let calls = 0
  expect(await until(() => ++calls >= 3 && calls, { interval: 1 })).toBe(3)
  expect(await until(async () => ({ found: true }))).toEqual({ found: true })
})

it('names what it waited for when it times out', async () => {
  const room: string[] = []
  await expect(until(() => room.includes('init'), { timeout: 30, interval: 5 })).rejects.toThrow(
    /^until: not true after 30 ms: \(\) => room\.includes\(["']init["']\)$/,
  )
  await expect(until(() => false, { timeout: 0, what: 'the init message' })).rejects.toThrow(
    'until: not true after 0 ms: the init message',
  )
})

it('fails at once when the check throws', async () => {
  let calls = 0
  const check = () => {
    calls++
    throw new Error('broken check')
  }
  await expect(until(check)).rejects.toThrow('broken check')
  expect(calls).toBe(1)
})
