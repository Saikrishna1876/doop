import { expect, it } from 'vitest'
import {
  type Conn,
  connectionFor,
  connections,
  joinConnection,
  leaveConnection,
  openRooms,
  room,
} from '../server/realtime/rooms.ts'

it('keeps sockets indexed by canvas until the last connection leaves', () => {
  const first = { ws: {}, canvasId: 'a', userId: 'one' } as Conn
  const second = { ws: {}, canvasId: 'a', userId: 'two' } as Conn
  const other = { ws: {}, canvasId: 'b' } as Conn
  for (const conn of [first, other, second]) joinConnection(conn)

  expect([...room('a')]).toEqual([first, second])
  expect([...room('b')]).toEqual([other])
  expect(room('unknown').size).toBe(0)
  expect(openRooms()).toEqual(new Set(['a', 'b']))
  expect(() => joinConnection({ ...first, canvasId: 'b' })).toThrow('already joined')
  expect(connectionFor(first.ws)).toBe(first)

  expect(leaveConnection(first.ws)).toBe(first)
  expect(leaveConnection(first.ws)).toBeUndefined()
  expect(connectionFor(first.ws)).toBeUndefined()
  expect([...room('a')]).toEqual([second])
  leaveConnection(second.ws)
  expect(room('a').size).toBe(0)
  expect(openRooms()).toEqual(new Set(['b']))
  expect([...connections()]).toEqual([other])
  leaveConnection(other.ws)
  expect(openRooms().size).toBe(0)
})
