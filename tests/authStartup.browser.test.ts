import { randomBytes } from 'node:crypto'
import { readFileSync, symlinkSync } from 'node:fs'
import path from 'node:path'
import type { HTTPRequest } from 'puppeteer-core'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { findBrowserPath } from '../server/screenshot'
import { translateIn } from '../src/lib/i18n'
import { browserRig, pagePerTest, screenshotPath } from './browser'
import { startServer, type Server } from './harness'

const EMAIL = 'input[autocomplete="email"]'
const CALLOUT = '[data-slot="callout"]'

describe.skipIf(!findBrowserPath())('sign-in startup', () => {
  const pages = pagePerTest()
  let server: Server
  let staticIndex: string

  beforeAll(async () => {
    const { builtDir } = browserRig()
    staticIndex = readFileSync(path.join(builtDir, 'index.html'), 'utf8')
    server = await startServer({
      NODE_ENV: 'production',
      BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
      DEFAULT_LOCALE: 'pt-BR',
    })
    symlinkSync(builtDir, path.join(server.dataDir, 'dist'), 'junction')
  })

  afterAll(async () => {
    await server?.stop()
  })

  async function openSignIn({ serveStaticHtml = false, search = '' } = {}) {
    const page = await pages.open()
    await page.setViewport({ width: 960, height: 720 })
    const fontRequests: HTTPRequest[] = []
    const localeRequests: HTTPRequest[] = []
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.origin === 'https://fonts.googleapis.com' && url.pathname === '/css2') {
        fontRequests.push(request)
        return
      }
      if (url.origin === server.base && url.pathname === '/api/locale-config') {
        localeRequests.push(request)
        return
      }
      if (serveStaticHtml && request.isNavigationRequest() && url.pathname === '/auth') {
        return request.respond({ contentType: 'text/html', body: staticIndex })
      }
      return request.continue()
    })
    if (serveStaticHtml) {
      // Keep the intercepted request pending for as long as the test needs.
      await page.evaluateOnNewDocument(() => {
        const fetch = window.fetch.bind(window)
        window.fetch = (input, init) => fetch(input, input === '/api/locale-config' ? { ...init, signal: null } : init)
      })
    }
    await page.goto(`${server.base}/auth${search}`, { waitUntil: 'domcontentloaded' })
    return { page, fontRequests, localeRequests }
  }

  it('opens in the server language while the font stylesheet is pending', async () => {
    const { page, fontRequests, localeRequests } = await openSignIn()
    await page.waitForSelector(EMAIL, { visible: true })
    expect(await page.$eval('html', (html) => html.lang)).toBe('pt-BR')
    expect(await page.$eval('h1', (heading) => heading.textContent)).toBe('Que bom ver você de novo.')
    expect(localeRequests).toHaveLength(0)
    expect(fontRequests).toHaveLength(1)

    await page.type(EMAIL, 'designer@example.test')
    expect(await page.$eval(EMAIL, (input) => (input as HTMLInputElement).value)).toBe('designer@example.test')
    await page.screenshot({ path: screenshotPath('doop-621-auth-production.png') })

    await fontRequests[0]!.respond({ contentType: 'text/css', body: '/* loaded */' })
    await page.waitForSelector('link[href^="https://fonts.googleapis.com/css2"][media="all"]')
  })

  it('preserves typed email when a static build receives the server language', async () => {
    const { page, fontRequests, localeRequests } = await openSignIn({ serveStaticHtml: true })
    await page.waitForSelector(EMAIL, { visible: true })
    expect(await page.$eval('h1', (heading) => heading.textContent)).toBe('Welcome back.')
    expect(fontRequests).toHaveLength(1)
    expect(localeRequests).toHaveLength(1)

    await page.type(EMAIL, 'designer@example.test')
    expect(await page.$eval(EMAIL, (input) => (input as HTMLInputElement).value)).toBe('designer@example.test')
    await page.screenshot({ path: screenshotPath('doop-621-auth-pending.png') })

    await localeRequests[0]!.continue()
    await page.waitForFunction(() => document.querySelector('h1')?.textContent === 'Que bom ver você de novo.')
    expect(await page.$eval(EMAIL, (input) => (input as HTMLInputElement).value)).toBe('designer@example.test')
    expect(await page.$eval(EMAIL, (input) => input === document.activeElement)).toBe(true)
    await fontRequests[0]!.abort()
  })

  it.each([
    ['SSO errors', '?error=account_not_linked', 'auth.ssoAccountNotLinked'],
    ['email-change notices', '?email-change=confirmed', 'account.emailChangeConfirmed'],
    ['email-change errors', '?email-change=confirmed&error=TOKEN_EXPIRED', 'account.emailChangeLinkExpired'],
  ] as const)('updates %s when a static build receives the server language', async (_name, search, key) => {
    const { page, fontRequests, localeRequests } = await openSignIn({ serveStaticHtml: true, search })
    const callout = await page.waitForSelector(CALLOUT, { visible: true })
    expect(await callout!.evaluate((element) => element.textContent)).toBe(translateIn('en', key))

    await localeRequests[0]!.continue()
    await page.waitForFunction(
      (selector, message) => document.querySelector(selector)?.textContent === message,
      {},
      CALLOUT,
      translateIn('pt-BR', key),
    )
    await fontRequests[0]!.abort()
  })
})
