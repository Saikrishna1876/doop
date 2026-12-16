import { describe, expect, it } from 'vitest'
import { isLoopbackHost, localSignInTarget } from '../src/lib/localSignIn'

describe('local sign-in link', () => {
  it('acts only on this machine', () => {
    for (const host of ['localhost', 'perf.doop.localhost', '127.0.0.1', '[::1]'])
      expect(isLoopbackHost(host), host).toBe(true)
    for (const host of [
      'doop.design',
      'app.doop.design',
      'localhost.doop.design',
      'evil-localhost',
      'perf.127.0.0.1.nip.io',
      '127.0.0.2',
      '192.168.1.10',
    ])
      expect(isLoopbackHost(host), host).toBe(false)
  })

  it('lands only on a path of the same origin', () => {
    expect(localSignInTarget('/c/abc?page=2')).toBe('/c/abc?page=2')
    expect(localSignInTarget(null)).toBe('/')
    for (const to of ['https://evil.example', '//evil.example', '/\\evil.example', 'c/abc', ''])
      expect(localSignInTarget(to), to).toBe('/')
  })
})
