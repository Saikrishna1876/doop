import { expect, it } from 'vitest'
import { portableFrameAssetUrls, resolveFrameAssetUrls } from '../shared/frameAssetUrls.ts'

const origin = 'https://doop.example:4400'
const img = '/a/A12345678_.webp'
const font = '/a/F12345678-.woff2'

it('binds image and font references to Doop while preserving the imported base and other URLs', () => {
  const source =
    '<base href="https://import.example/shop/">' +
    `<style>@font-face{src:url("${font}")}.tile{background:url(${img})}</style>` +
    `<img src=${img} srcset="${img} 1x, /images/shop.webp 2x">` +
    `<div style="background:url(&quot;${img}&quot;)"></div>` +
    `<image href="${img}?download#one"/>` +
    `<img src="https://import.example${img}"><img src="/a/logo.webp">` +
    `<script>const example = "${img}";</script><p>${img}</p>`

  const rendered = resolveFrameAssetUrls(source, origin)

  expect(rendered).toContain('<base href="https://import.example/shop/">')
  expect(rendered).toContain(`@font-face{src:url("${origin}${font}")}`)
  expect(rendered).toContain(`.tile{background:url(${origin}${img})}`)
  expect(rendered).toContain(`src=${origin}${img} srcset="${origin}${img} 1x, /images/shop.webp 2x"`)
  expect(rendered).toContain(`url(&quot;${origin}${img}&quot;)`)
  expect(rendered).toContain(`href="${origin}${img}?download#one"`)
  expect(rendered).toContain(`<img src="https://import.example${img}"><img src="/a/logo.webp">`)
  expect(rendered).toContain(`<script>const example = "${img}";</script><p>${img}</p>`)
  expect(portableFrameAssetUrls(rendered, origin)).toBe(source)
})

it('leaves URL-like text in CSS comments and strings intact', () => {
  const content = `/* url(${img}) */ .label::before{content:"url(${img})"}`
  const attr = `--label:&quot;url(${img})&quot;;background:url(${img})`
  const source = `<base href="https://import.example/"><style>${content}</style><div style="${attr}"></div>`
  const rendered = resolveFrameAssetUrls(source, origin)

  expect(rendered).toContain(`<style>${content}</style>`)
  expect(rendered).toContain(`--label:&quot;url(${img})&quot;;background:url(${origin}${img})`)
  expect(portableFrameAssetUrls(rendered, origin)).toBe(source)
})

it('uses HTML quote escapes only in style attributes and honors escaped quotes', () => {
  const raw = `div{--a:&quot;;background:url(${img});--b:&quot;}`
  const inline = `--label:&quot;a \\&quot; b&quot;;background:url(${img});--tail:&quot;x&quot;`
  const source = `<base href="https://import.example/"><style>${raw}</style><div style="${inline}"></div>`
  const rendered = resolveFrameAssetUrls(source, origin)

  expect(rendered).toBe(source.replaceAll(`url(${img})`, `url(${origin}${img})`))
  expect(portableFrameAssetUrls(rendered, origin)).toBe(source)
})

it('recognizes encoded CSS comments and preserves escaped quotes inside a URL', () => {
  const url = `${img}?label=\\&quot;example\\&quot;`
  const source =
    '<base href="https://import.example/">' +
    `<div style="&#47;* &quot; */background:url(&quot;${url}&quot;);--tail:&quot;x&quot;"></div>`

  const rendered = resolveFrameAssetUrls(source, origin)
  expect(rendered).toBe(source.replace(url, origin + url))
  expect(portableFrameAssetUrls(rendered, origin)).toBe(source)
})

it('consumes an unterminated CSS string containing many escaped quotes', () => {
  const source =
    '<base href="https://import.example/"><style>.x{--content:"' +
    '\\"'.repeat(100_000) +
    `background:url(${img})}</style>`
  expect(resolveFrameAssetUrls(source, origin)).toBe(source)
})

it('leaves ordinary canvas HTML relative and resolves paths for downloaded files', () => {
  const source = `<!-- <base href="https://import.example/"> --><img src="${img}">`
  expect(resolveFrameAssetUrls(source, origin)).toBe(source)
  expect(resolveFrameAssetUrls(source, origin, true)).toContain(`src="${origin}${img}"`)
})
