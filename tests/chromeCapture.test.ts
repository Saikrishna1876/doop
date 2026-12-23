// @vitest-environment happy-dom
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import script from '../chrome-extension/capture.js?raw'
vi.mock('../src/lib/api', () => ({ api: {} }))
vi.mock('../src/lib/store', () => ({ useStore: {} }))
vi.mock('../src/lib/history', () => ({ recordCreate: vi.fn() }))
vi.mock('../src/lib/framePlacement', () => ({ frameCenterPosition: vi.fn(), stageViewportSize: vi.fn() }))
import { CAPTURE_PREFIX, parseWebCapture } from '../src/lib/webCapture'

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  document.body.replaceWith(document.createElement('body'))
  document.head.querySelectorAll('style').forEach((el) => el.remove())
})

const defaultStyles = {
  color: 'rgb(255, 0, 0)',
  '-webkit-user-modify': 'read-only',
  'user-select': 'none',
}

function startCapture(
  markup: string,
  width = 1200,
  height = 900,
  stylesFor: (element: Element) => Record<string, string> = () => defaultStyles,
  viewport = {},
) {
  document.body.innerHTML = markup
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(width)
  vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(height)
  let toolbar: ShadowRoot
  const attachShadow = Element.prototype.attachShadow
  vi.spyOn(Element.prototype, 'attachShadow').mockImplementation(function (this: Element, options) {
    toolbar = attachShadow.call(this, options)
    return toolbar
  })
  const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValue(undefined)
  const captureWindow: {
    URL: typeof URL
    setTimeout: typeof setTimeout
    __doopCapture?: (mode: string, frozenView?: string) => void
    __doopCaptureCleanup?: () => void
  } = { URL, setTimeout, ...viewport }
  runInNewContext(script, {
    window: captureWindow,
    document,
    navigator: { clipboard: { writeText } },
    Node,
    Element,
    HTMLImageElement,
    HTMLInputElement,
    HTMLTextAreaElement,
    TextEncoder,
    getComputedStyle: (element: Element) => {
      const values: Record<string, string> = element.getRootNode() instanceof ShadowRoot ? {} : stylesFor(element)
      return Object.assign(Object.keys(values), {
        display: 'block',
        position: 'static',
        getPropertyValue: (property: string) => values[property] ?? '',
      })
    },
  })
  captureWindow.__doopCapture!('page', 'innerHeight' in viewport ? 'data:image/png;base64,test' : undefined)
  const status = toolbar!.querySelector('span')!
  const cleanup = () => captureWindow.__doopCaptureCleanup!()
  return { status, writeText, cleanup }
}

function capture(...args: Parameters<typeof startCapture>) {
  const { status, writeText, cleanup } = startCapture(...args)
  status.querySelector('button')?.click()
  cleanup()
  return { status: status.textContent, writeText }
}

describe('Chrome capture script', () => {
  it.each([false, true])('restores the scroll position after a full-page scan (cancelled: %s)', async (cancel) => {
    vi.useFakeTimers()
    vi.spyOn(HTMLImageElement.prototype, 'decode').mockResolvedValue(undefined)
    let revealed = false
    const scrollTo = vi.fn(({ top }: ScrollToOptions) => {
      if (top === 1500) revealed = true
    })
    const viewport = { innerHeight: 500, scrollX: 25, scrollY: 300, scrollTo }
    Object.defineProperty(document, 'getAnimations', { configurable: true, value: () => [] })
    try {
      const { status, writeText, cleanup } = startCapture(
        '<section>Offscreen</section>',
        1000,
        2000,
        () => ({ opacity: revealed ? '1' : '0' }),
        viewport,
      )
      await vi.advanceTimersByTimeAsync(0)
      const still = (status.getRootNode() as ShadowRoot).querySelector('.frozen')
      expect(still).toBeTruthy()
      expect(status.textContent).toContain('Loading offscreen')
      const progress = status.parentElement!.querySelector('progress')!
      expect(progress.value).toBe(0)
      if (!cancel) {
        await vi.advanceTimersByTimeAsync(160)
        expect(progress.value / progress.max).toBe(0.5)
        await vi.advanceTimersByTimeAsync(160)
        expect(progress.value).toBe(progress.max)
      }
      if (cancel) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      await vi.runAllTimersAsync()
      expect(still!.isConnected).toBe(false)
      expect(progress.isConnected).toBe(false)
      expect(scrollTo).toHaveBeenLastCalledWith({ left: 25, top: 300, behavior: 'instant' })
      if (cancel) {
        expect(scrollTo).toHaveBeenCalledTimes(2)
        expect(status.querySelector('button')).toBeNull()
      } else {
        status.querySelector('button')!.click()
        const { html } = parseWebCapture(writeText.mock.calls[0]![0])
        expect(html).not.toContain('base64,test')
        const doc = new DOMParser().parseFromString(html, 'text/html')
        expect(doc.querySelector('section')!.style.opacity).toBe('1')
      }
      cleanup()
    } finally {
      Reflect.deleteProperty(document, 'getAnimations')
    }
  })

  it('recovers declared lazy images and keeps the selected artwork for loaded responsive images', () => {
    const pixel = 'data:image/gif;base64,R0lGODlhAQABAHAAACH5BAEAAAAALAAAAAABAAEAAAICRAEAOw=='
    const responsive = 'https://cdn.example/large.webp'
    vi.spyOn(HTMLImageElement.prototype, 'currentSrc', 'get').mockImplementation(function (this: HTMLImageElement) {
      if (this.id === 'responsive') return responsive
      return this.closest('picture') ? pixel : this.src
    })
    for (const dimension of ['naturalWidth', 'naturalHeight'] as const) {
      vi.spyOn(HTMLImageElement.prototype, dimension, 'get').mockImplementation(function (this: HTMLImageElement) {
        return this.currentSrc === pixel ? 1 : 400
      })
    }
    const { writeText } = capture(`
      <picture><source srcset="${pixel}"><img id="picture" src="/product.jpg"></picture>
      <img id="lazy" src="${pixel}" data-src="./photo.jpg">
      <img id="deferred" data-lazy-src="//cdn.example/card.png">
      <picture><img id="responsive" src="/fallback.jpg" data-src="/stale.jpg"></picture>
      <img id="pixel" src="${pixel}">
      <img id="missing" data-src="javascript:void(0)">
    `)
    const { html } = parseWebCapture(writeText.mock.calls[0]![0])
    const doc = new DOMParser().parseFromString(html, 'text/html')
    expect([...doc.querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual([
      new URL('/product.jpg', document.baseURI).href,
      new URL('./photo.jpg', document.baseURI).href,
      new URL('//cdn.example/card.png', document.baseURI).href,
      responsive,
      pixel,
      null,
    ])
  })

  it('keeps the displayed size of intrinsic responsive images and preserves explicit CSS sizing', () => {
    vi.spyOn(HTMLImageElement.prototype, 'naturalWidth', 'get').mockReturnValue(217)
    const { writeText } = capture(
      '<picture><source srcset="/logo@2x.png 2x"><img src="/logo.png"></picture>' +
        '<img srcset="/logo@2x.png 2x"><img class="fluid" srcset="/photo@2x.png 2x">' +
        '<img class="fixed-height" srcset="/photo@2x.png 2x"><img src="/plain.png">',
      1200,
      900,
      (el) => {
        if (!(el instanceof HTMLImageElement)) return defaultStyles
        const width = el.classList.contains('fluid') ? '75%' : 'auto'
        const height = el.classList.contains('fixed-height') ? '32px' : 'auto'
        Object.defineProperty(el, 'computedStyleMap', {
          configurable: true,
          value: () => new Map(Object.entries({ width, height })),
        })
        return { ...defaultStyles, width: '217px', height: '49px' }
      },
    )
    const { html } = parseWebCapture(writeText.mock.calls[0]![0])
    const doc = new DOMParser().parseFromString(html, 'text/html')
    expect([...doc.querySelectorAll('img')].map((img) => [img.style.width, img.style.height])).toEqual([
      ['217px', 'auto'],
      ['217px', 'auto'],
      ['75%', 'auto'],
      ['auto', '32px'],
      ['auto', 'auto'],
    ])
  })

  it('carries symbol paint rules without assigning an inherited fill to unstyled paths', () => {
    const sheet = document.createElement('style')
    sheet.textContent = '.sprite .ink{stroke:currentColor;stroke-linecap:round}.fade{stop-opacity:.4}'
    document.head.append(sheet)
    const { writeText, status } = capture(
      '<svg class="sprite"><defs><symbol id="shape"><path class="ink" stroke-linejoin="bevel"/><path id="plain"/>' +
        '<linearGradient id="shade"><stop class="fade"/></linearGradient></symbol></defs></svg>' +
        '<svg><use href="#shape" fill="red"/><use href="#shape" fill="blue"/></svg>',
    )
    expect(status).toContain('Ready')
    const { html } = parseWebCapture(writeText.mock.calls[0]![0])
    const doc = new DOMParser().parseFromString(html, 'text/html')
    expect(doc.querySelector('.ink')!.getAttribute('stroke-linejoin')).toBe('bevel')
    expect(doc.querySelector('.ink')!.hasAttribute('data-capture-svg')).toBe(true)
    expect(doc.querySelector('#plain')!.hasAttribute('fill')).toBe(false)
    expect(doc.querySelector('.fade')!.hasAttribute('data-capture-svg')).toBe(true)
    expect(html).toMatch(/stroke:\s*currentcolor/i)
    expect(html).toMatch(/stroke-linecap:\s*round/)
    expect(html).toMatch(/stop-opacity:\s*0?\.4/)
  })

  it('fits repeated styles over 3 MB into one frame and keeps per-element differences editable', () => {
    const shared = 'abcdef'.repeat(5_100)
    const markup = '<p class="row wide">First</p>' + '<p class="row">Next</p>'.repeat(99)
    const { writeText } = capture(markup, 1200, 900, (element) => ({
      ...defaultStyles,
      'font-family': shared,
      width: element.classList.contains('wide') ? '48px' : '24px',
    }))
    const { html } = parseWebCapture(writeText.mock.calls[0]![0])
    expect(new TextEncoder().encode(html).length).toBeLessThan(100_000)
    const doc = new DOMParser().parseFromString(html, 'text/html')
    const rows = doc.querySelectorAll<HTMLElement>('.row')
    expect(rows.length).toBe(100)
    document.head.append(doc.querySelector('style')!)
    document.body.replaceWith(doc.body)
    expect(getComputedStyle(rows[0]!).fontFamily).toBe(shared)
    expect(getComputedStyle(rows[1]!).fontFamily).toBe(shared)
    expect(getComputedStyle(rows[0]!).width).toBe('48px')
    expect(getComputedStyle(rows[1]!).width).toBe('24px')
    rows[1]!.style.width = '60px'
    expect(getComputedStyle(rows[1]!).width).toBe('60px')
    expect(getComputedStyle(rows[0]!).width).toBe('48px')
  })

  it('keeps inherited styles on the parent and preserves an explicit child override and non-inherited geometry', () => {
    const { writeText } = capture('<div><p>Inherit</p><p class="override">Override</p></div>', 800, 600, (el) => ({
      color: el.classList.contains('override') ? 'black' : 'red',
      width: '36px',
    }))
    const result = parseWebCapture(writeText.mock.calls[0]![0])
    expect(result.stylesheet).toBeUndefined()
    const doc = new DOMParser().parseFromString(result.html, 'text/html')
    expect(doc.body.style.color).toBe('red')
    expect(doc.querySelector('p')!.style.color).toBe('')
    expect(doc.querySelector<HTMLElement>('.override')!.style.color).toBe('black')
    expect(doc.querySelector('p')!.style.width).toBe('36px')
  })

  it('keeps an oversized inline capture self-contained when identical rules fit inside the frame', () => {
    const family = 'abc'.repeat(12_000)
    const { writeText } = capture('<p>Text</p>'.repeat(90), 800, 600, (el) => ({
      'font-family': el.localName === 'p' ? family : 'serif',
    }))
    const result = parseWebCapture(writeText.mock.calls[0]![0])
    expect(result.stylesheet).toBeUndefined()
    expect(result.html.length).toBeLessThan(50_000)
    expect(result.html.split(family)).toHaveLength(2)
    const doc = new DOMParser().parseFromString(result.html, 'text/html')
    const paragraphs = [...doc.querySelectorAll('p')]
    expect(paragraphs).toHaveLength(90)
    expect(new Set(paragraphs.map((el) => el.getAttribute('data-capture-style'))).size).toBe(1)
  })

  it('keeps CSS strings containing HTML delimiters in attributes during the clipboard round trip', () => {
    const value = '"</style><b>text</b>"'
    const { writeText } = capture('<p>First</p><p>Second</p>', 1200, 900, () => ({
      color: 'red',
      'font-family': value,
    }))
    const { html } = parseWebCapture(writeText.mock.calls[0]![0])
    const doc = new DOMParser().parseFromString(html, 'text/html')
    expect(doc.querySelector('b')).toBeNull()
    expect(doc.body.style.getPropertyValue('font-family')).toContain('</style><b>text</b>')
  })

  it('keeps editable markup in the frame and moves oversized CSS into a separate clipboard field', () => {
    const family = 'abc'.repeat(1_010_000)
    const { writeText } = capture('<p>Editable</p>', 1200, 900, () => ({ 'font-family': family }))
    const text = writeText.mock.calls[0]![0]
    expect(text.startsWith('DOOP_CAPTURE_V2\n')).toBe(true)
    const result = parseWebCapture(text)
    expect(result.html.length).toBeLessThan(1500)
    expect(result.html).toContain('>Editable</p>')
    expect(result.stylesheet).toContain(family)
  })

  it('still rejects markup that exceeds the byte limit after sharing styles', () => {
    const { status, writeText } = capture('<p>' + '界'.repeat(1_000_000) + '</p>')
    expect(status).toContain('Select a smaller section')
    expect(writeText).not.toHaveBeenCalled()
  })

  it('omits editing restrictions while retaining visual styles through import', () => {
    const { writeText } = capture('<p>Hello</p>')
    const result = parseWebCapture(writeText.mock.calls[0]![0])
    const doc = new DOMParser().parseFromString(result.html, 'text/html')
    const paragraph = doc.querySelector('p')!
    paragraph.contentEditable = 'true'
    document.head.append(doc.querySelector('style')!)
    document.body.replaceWith(doc.body)
    expect(getComputedStyle(paragraph).color).toBe('rgb(255, 0, 0)')
    expect(paragraph.style.getPropertyValue('-webkit-user-modify')).toBe('')
    expect(paragraph.style.getPropertyValue('user-select')).toBe('')
  })

  it('preserves control types without exporting form values or checked state', () => {
    const { writeText } = capture(
      '<input type="checkbox" checked value="secret"><input type="radio" checked><input type="password" value="secret"><textarea>private text</textarea>',
    )
    const result = parseWebCapture(writeText.mock.calls[0]![0])
    const doc = new DOMParser().parseFromString(result.html, 'text/html')
    expect([...doc.querySelectorAll('input')].map((input) => input.type)).toEqual(['checkbox', 'radio', 'password'])
    expect(doc.querySelector('[checked], [value]')).toBeNull()
    expect(result.html).not.toContain('secret')
    expect(result.html).not.toContain('private text')
  })

  it.each([
    [30001, 900],
    [1200, 100001],
  ])('rejects dimensions %i × %i before offering copy', (width, height) => {
    const { status, writeText } = capture('<p>Hello</p>', width, height)
    expect(status).toContain('Select a smaller section')
    expect(writeText).not.toHaveBeenCalled()
  })

  it('allows the importer’s maximum dimensions', () => {
    const { writeText } = capture('<p>Hello</p>', 30000, 100000)
    const text = writeText.mock.calls[0]![0]
    expect(text.startsWith(CAPTURE_PREFIX)).toBe(true)
    expect(parseWebCapture(text)).toMatchObject({ width: 30000, height: 100000 })
  })
})
