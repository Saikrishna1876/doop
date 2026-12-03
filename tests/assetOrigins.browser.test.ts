import { readFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { findBrowserPath } from '../server/screenshot.ts'
import { pagePerTest, screenshotPath, serveBuilt, type BuiltServer } from './browser.ts'
import { Client, freePort, startServer, type Server } from './harness.ts'

const image = Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="420" height="200" viewBox="0 0 420 200">' +
    '<rect width="420" height="200" rx="12" fill="#d9edff"/>' +
    '<circle cx="318" cy="54" r="27" fill="#ffbc62"/>' +
    '<path d="M0 200 133 58 260 200M144 200 285 91 420 200" fill="#376bd5"/>' +
    '<path d="M53 200 133 58 177 126 136 111 108 130Z" fill="#fff"/>' +
    '<path d="M0 200 18 151 100 200M276 200 357 142 420 180V200" fill="#25498d"/></svg>',
)
const font = readFileSync(new URL('./fixtures/fonts/nunito-sans-bold-italic.woff2', import.meta.url))
const websiteBase = 'https://website.example/design/'

describe.skipIf(!findBrowserPath())('uploaded assets across Doop origins', () => {
  const pages = pagePerTest()
  const frontends: BuiltServer[] = []
  let server: Server

  afterAll(async () => {
    await Promise.all([...frontends.map((web) => web.close()), server?.stop()])
  })

  it('renders Doop uploads through either origin while respecting an imported website base', async () => {
    const port = await freePort()
    const target = `http://localhost:${port}`
    const proxy = {
      '/a/': { target },
      '/api': { target },
      '/u/': { target },
      '/ws': { target: `ws://localhost:${port}`, ws: true },
    }
    const canonical = await serveBuilt(proxy)
    frontends.push(canonical)
    const alternate = await serveBuilt(proxy)
    frontends.push(alternate)
    server = await startServer({ PORT: String(port), BETTER_AUTH_URL: canonical.origin })

    const owner = await new Client(server).signUp('asset-origins@test.dev', 'Asset Tester')
    const { id: canvasId } = (await (await owner.post('/api/canvases', { name: 'Asset origin test' })).json()) as {
      id: string
    }
    const { secret } = (await (await owner.post('/api/agent-keys', { name: 'Asset test agent' })).json()) as {
      secret: string
    }
    const agent = new McpClient({ name: 'asset-origin-test', version: '1.0.0' })
    await agent.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', server.base), {
        requestInit: { headers: { Authorization: `Bearer ${secret}` } },
      }),
    )
    async function upload<T>(name: string, args: Record<string, unknown>): Promise<T> {
      const result = await agent.callTool({
        name,
        arguments: { canvas_id: canvasId, agent_name: 'Asset test agent', ...args },
      })
      expect(result.isError, JSON.stringify(result.content)).toBeFalsy()
      const block = (result.content as { type: string; text?: string }[]).find((item) => item.type === 'text')
      return JSON.parse(block!.text!) as T
    }

    let uploaded: { url: string; usage: string }
    try {
      uploaded = await upload('upload_asset', { data: image.toString('base64') })
      expect(uploaded.url).toMatch(/^\/a\/[\w-]+\.svg$/)
      expect(uploaded.usage).toContain(`src="${uploaded.url}"`)
      const { upload_url: ticket } = await upload<{ upload_url: string }>('upload_asset', { local_file: true })
      expect(new URL(ticket).origin).toBe(canonical.origin)
      const stored = await fetch(ticket, { method: 'PUT', body: new Uint8Array(image) })
      expect(stored.status).toBe(200)
      expect(await stored.json()).toMatchObject({ url: expect.stringMatching(/^\/a\/[\w-]+\.svg$/) })
      expect(
        await upload('upload_font', { data: font.toString('base64'), file_name: 'NunitoSans-BoldItalic.woff2' }),
      ).toMatchObject({ family: 'Nunito Sans' })
    } finally {
      await agent.close()
    }

    const created = await owner.post(`/api/canvases/${canvasId}/frames`, {
      name: 'Uploaded image and font',
      width: 480,
      height: 345,
      html: `<!doctype html><html><head><base href="${websiteBase}"></head>
        <body style="margin:30px;background:#f7faff;color:#183262">
        <img id="uploaded" src="${uploaded.url}" width="420" height="200" alt="Illustration of mountains under the sun">
        <h1 style="margin:18px 0 0;font:italic 700 34px 'Nunito Sans',serif">Uploaded image and font</h1>
        <img id="original" src="original.svg" width="28" height="12" alt="">
        </body></html>`,
    })
    expect(created.status).toBe(200)
    const { id: frameId } = (await created.json()) as { id: string }
    const page = await pages.open()
    await page.setViewport({ width: 1280, height: 800 })
    const domain = new URL(canonical.origin).hostname
    await page
      .browserContext()
      .setCookie(...[...owner.cookies].map(([name, value]) => ({ name, value, domain, path: '/' })))

    let blockCanonicalAssets = false
    await page.setCacheEnabled(false)
    await page.setRequestInterception(true)
    page.on('request', (request) => {
      const url = new URL(request.url())
      if (url.href === new URL('original.svg', websiteBase).href) {
        return request.respond({ status: 200, contentType: 'image/svg+xml', body: image })
      }
      return blockCanonicalAssets && url.origin === canonical.origin && url.pathname.startsWith('/a/')
        ? request.abort()
        : request.continue()
    })

    for (const web of [canonical, alternate]) {
      blockCanonicalAssets = web === alternate
      const fontLoaded = page.waitForResponse(
        (response) =>
          response.url().startsWith(`${web.origin}/a/`) && response.url().endsWith('.woff2') && response.ok(),
      )
      await page.goto(`${web.origin}/c/${canvasId}`)
      const iframe = await page.waitForSelector('iframe[title="Uploaded image and font"]')
      const frame = await iframe!.contentFrame()
      await frame.waitForFunction(
        () => [...document.images].every((img) => img.naturalWidth === 420) && document.images.length === 2,
      )
      expect(await frame.$eval('img#uploaded', (img) => img.currentSrc)).toBe(new URL(uploaded.url, web.origin).href)
      expect(await frame.$eval('img#original', (img) => img.currentSrc)).toBe(new URL('original.svg', websiteBase).href)
      await fontLoaded
      expect(
        await frame.evaluate(async () => {
          const faces = await document.fonts.load('italic 700 34px "Nunito Sans"')
          return faces.some((face) => face.status === 'loaded')
        }),
      ).toBe(true)
      if (blockCanonicalAssets) await page.screenshot({ path: screenshotPath('doop-issue-784-imported.png') })
    }
    const replaced = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === `/api/frames/${frameId}` &&
        response.request().method() === 'PATCH' &&
        response.ok(),
    )
    await page.$eval(
      'iframe[title="Uploaded image and font"]',
      (iframe, original, url) =>
        iframe.contentWindow?.postMessage(
          {
            type: 'doop:replace-image',
            selector: '#original',
            image: { kind: 'img', src: original },
            url,
          },
          '*',
        ),
      new URL('original.svg', websiteBase).href,
      uploaded.url,
    )
    const edit = JSON.parse((await (await replaced).request().fetchPostData())!) as { html: string }
    expect(edit.html).toContain(`<base href="${websiteBase}">`)
    expect(edit.html.split(`src="${uploaded.url}"`)).toHaveLength(3)
    expect(edit.html).not.toContain(alternate.origin)
  }, 70_000)
})
