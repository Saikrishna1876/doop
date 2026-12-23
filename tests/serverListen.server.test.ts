import { once } from 'node:events'
import { createConnection } from 'node:net'
import { networkInterfaces } from 'node:os'
import { expect, it } from 'vitest'
import { startServer } from './harness'

/*
 * An IPv4 address of this machine other than 127.0.0.1, to tell "every interface" from "loopback only". Linux and
 * Windows answer the whole of 127.0.0.0/8 on loopback, so 127.0.0.2 does. macOS answers only the addresses lo0 carries,
 * 127.0.0.1 unless another is aliased: a connect to 127.0.0.2 there is neither answered nor refused, it hangs. So a Mac
 * uses one of its own network addresses, and one with no network at all has none to try.
 */
const ownIPv4 = Object.values(networkInterfaces())
  .flat()
  .filter((address) => address?.family === 'IPv4')
const alternateIPv4 =
  process.platform !== 'darwin' || ownIPv4.some((address) => address?.address === '127.0.0.2')
    ? '127.0.0.2'
    : ownIPv4.find((address) => !address?.internal)?.address

async function connect(host: string, port: number): Promise<void> {
  const socket = createConnection({ host, port, timeout: 5_000 })
  socket.on('timeout', () => socket.destroy(Object.assign(new Error(`no answer from ${host}`), { code: 'ETIMEDOUT' })))
  try {
    await once(socket, 'connect')
  } finally {
    socket.destroy()
  }
}

it('listens on IPv4 and IPv6 interfaces by default', async () => {
  const server = await startServer({ HOST: '' })
  try {
    await expect(connect('127.0.0.1', server.port)).resolves.toBeUndefined()
    if (alternateIPv4) await expect(connect(alternateIPv4, server.port)).resolves.toBeUndefined()
    expect((await fetch(`http://[::1]:${server.port}/healthz`)).ok).toBe(true)
    expect(server.startupUrl).toBe(`http://localhost:${server.port}`)
    expect((await fetch(`${server.base}/healthz`)).ok).toBe(true)
  } finally {
    await server.stop()
  }
}, 30_000)

it.skipIf(!alternateIPv4)(
  'restricts connections to the configured interface',
  async () => {
    const server = await startServer({ HOST: '127.0.0.1' })
    try {
      expect((await fetch(`${server.base}/healthz`)).ok).toBe(true)
      expect(server.startupUrl).toBe(`http://127.0.0.1:${server.port}`)
      await expect(connect(alternateIPv4!, server.port)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
    } finally {
      await server.stop()
    }
  },
  30_000,
)

it('listens on the configured IPv6 interface and prints a valid URL', async () => {
  const server = await startServer({ HOST: '::1' })
  try {
    expect(server.startupUrl).toBe(`http://[::1]:${server.port}`)
    expect((await fetch(`${server.startupUrl}/healthz`)).ok).toBe(true)
    await expect(connect('127.0.0.1', server.port)).rejects.toMatchObject({ code: 'ECONNREFUSED' })
  } finally {
    await server.stop()
  }
}, 30_000)
