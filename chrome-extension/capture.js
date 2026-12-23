;(() => {
  if (window.__doopCapture) return
  const excludedStyles = new Set([
    '-webkit-user-modify',
    'user-modify',
    '-moz-user-modify',
    'user-select',
    '-webkit-user-select',
    '-moz-user-select',
  ])

  // The snapshot already contains the resolved values of the properties that
  // consume CSS variables. Copying a site's entire token library onto every
  // layer can dwarf the actual design.
  const omitStyle = (prop) => prop.startsWith('--') || excludedStyles.has(prop)

  function sectionAt(element) {
    if (!element.matches('a,button') || element.textContent.trim() || element.childElementCount) return element
    const style = getComputedStyle(element)
    if (
      style.position !== 'absolute' ||
      style.backgroundImage !== 'none' ||
      style.backgroundColor !== 'rgba(0, 0, 0, 0)'
    )
      return element
    const box = element.getBoundingClientRect()
    // A card-wide hit target can be a sibling of everything the user sees.
    for (let parent = element.parentElement; parent && parent !== document.body; parent = parent.parentElement) {
      const r = parent.getBoundingClientRect()
      if (Math.abs(r.width - box.width) > 2 || Math.abs(r.height - box.height) > 2) break
      if (parent.textContent.trim() || parent.querySelector('img,svg,video,canvas,picture')) return parent
    }
    return element
  }

  function capturedImageUrl(image) {
    const selected = image.currentSrc || (image.getAttribute('src')?.trim() ? image.src : '')
    // Lazy loaders can select a spacer through <picture> or put one on the
    // <img> itself. Keep the browser's responsive choice for loaded artwork.
    const spacer = image.naturalWidth === 1 && image.naturalHeight === 1
    if (selected && !spacer) return selected

    for (const attribute of ['data-src', 'data-lazy-src', 'data-original', 'src']) {
      const value = image.getAttribute(attribute)?.trim()
      if (!value || !window.URL.canParse(value, image.baseURI)) continue
      const url = new window.URL(value, image.baseURI)
      if (url.href !== selected && (url.protocol === 'https:' || url.protocol === 'http:')) return url.href
    }
    return selected
  }

  function mediaSnapshot(source) {
    const isVideo = source.localName === 'video'
    const width = isVideo ? source.videoWidth : source.width
    const height = isVideo ? source.videoHeight : source.height
    const image = document.createElement('img')
    if (width && height) {
      try {
        const bitmap = document.createElement('canvas')
        const scale = Math.min(1, 1920 / Math.max(width, height))
        bitmap.width = Math.max(1, Math.round(width * scale))
        bitmap.height = Math.max(1, Math.round(height * scale))
        bitmap.getContext('2d').drawImage(source, 0, 0, bitmap.width, bitmap.height)
        image.src = bitmap.toDataURL('image/webp', 0.94)
        return image
      } catch {
        // Cross-origin video pixels are private to the browser. Use its own
        // media renderer at the captured time when there is no poster.
      }
    }
    if (isVideo && source.poster) image.src = source.poster
    else if (isVideo && /^https?:/.test(source.currentSrc)) {
      const video = document.createElement('video')
      video.muted = true
      video.playsInline = true
      video.preload = 'auto'
      video.src = source.currentSrc.split('#')[0] + '#t=' + (source.currentTime || 0.001)
      return video
    }
    return image
  }

  // FontFaceSet names what the browser actually loaded. CSSOM supplies the
  // source URLs and the weight/style/range descriptors needed for matching.
  async function captureFonts(doc, layers) {
    const families = new Set()
    for (const { computed } of layers)
      for (const family of (computed.fontFamily || '').split(','))
        families.add(
          family
            .trim()
            .replace(/^["']|["']$/g, '')
            .toLowerCase(),
        )
    const loaded = new Set(
      [...document.fonts]
        .filter((f) => f.status === 'loaded')
        .map((f) => f.family.replace(/^["']|["']$/g, '').toLowerCase()),
    )
    const seen = new Set()
    const faces = []
    function visit(sheet) {
      if (!sheet || seen.has(sheet)) return
      seen.add(sheet)
      let rules
      try {
        rules = sheet.cssRules
      } catch {
        return
      }
      function walk(list) {
        for (const rule of list) {
          if (rule.type === 3) visit(rule.styleSheet)
          else if (rule.type === 5) {
            const family = rule.style.fontFamily.replace(/^["']|["']$/g, '').toLowerCase()
            if (families.has(family) && loaded.has(family)) faces.push({ rule, base: sheet.href || document.baseURI })
          } else if (rule.cssRules) walk(rule.cssRules)
        }
      }
      walk(rules)
    }
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets]) visit(sheet)
    const resources = new Set(window.performance.getEntriesByType('resource').map((e) => e.name))
    const files = new Map()
    const deadline = window.AbortSignal.timeout(3000)
    let budget = 1_500_000
    async function fontSource(url) {
      // The new frame has an opaque origin. Same-origin-only font responses
      // that worked on the source site would otherwise fail its CORS check.
      if (url.origin !== window.location.origin || !resources.has(url.href) || budget <= 0) return url.href
      try {
        const res = await window.fetch(url.href, { signal: deadline })
        if (!res.ok) return url.href
        const reader = res.body.getReader()
        const chunks = []
        let size = 0
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          size += value.byteLength
          if (size > budget) {
            await reader.cancel()
            return url.href
          }
          chunks.push(value)
        }
        budget -= size
        return await new Promise((resolve, reject) => {
          const file = new window.FileReader()
          file.onload = () => resolve(file.result)
          file.onerror = reject
          file.readAsDataURL(new window.Blob(chunks, { type: 'application/octet-stream' }))
        })
      } catch {
        return url.href
      }
    }
    const rules = new Set()
    for (const { rule, base } of faces) {
      const src = rule.style.getPropertyValue('src')
      const urls = [...src.matchAll(/url\("([^"]+)"\)/g)]
        .filter((match) => window.URL.canParse(match[1], base))
        .map((match) => new window.URL(match[1], base))
      const url = urls.find((candidate) => resources.has(candidate.href)) ?? urls[0]
      if (!url || !['https:', 'http:', 'data:'].includes(url.protocol)) continue
      if (!files.has(url.href)) files.set(url.href, await fontSource(url))
      const descriptors = [...rule.style]
        .filter((prop) => prop !== 'src')
        .map((prop) => prop + ':' + rule.style.getPropertyValue(prop))
      descriptors.push('src:url(' + JSON.stringify(files.get(url.href)) + ')')
      const css = '@font-face{' + descriptors.join(';') + '}'
      if (!css.includes('<')) rules.add(css)
    }
    if (rules.size) {
      const style = doc.createElement('style')
      style.textContent = [...rules].join('\n')
      doc.head.append(style)
    }
  }

  // Preserve auto, percentages and currentColor when the Typed OM exposes
  // them. Freezing those values to pixels or RGB can change child layout
  // or prevent a later text-color edit from reaching the element's border.
  const typedProperty =
    /^(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|margin(?:-[\w-]+)?|top|bottom|left|right|inset(?:-[\w-]+)?|flex-basis|transform-origin|perspective-origin|[\w-]+-color)$/
  function styleValue(computed, typed, prop) {
    if (typed && typedProperty.test(prop)) {
      const value = typed.get(prop)
      if (value) return value.toString()
    }
    return computed.getPropertyValue(prop)
  }

  // These properties inherit naturally on the flattened capture tree. Other
  // properties still use the measured browser baseline, even if a parent
  // happens to have the same value (e.g. width, opacity or a transform).
  const inherited = new Set(
    (
      'color color-scheme cursor direction fill fill-opacity fill-rule font-family font-size font-style font-weight ' +
      'font-stretch font-feature-settings font-kerning font-optical-sizing font-variation-settings font-size-adjust ' +
      'font-variant-caps font-variant-ligatures font-variant-numeric font-variant-east-asian font-variant-position ' +
      'letter-spacing line-height list-style-image list-style-position list-style-type stroke stroke-width stroke-linecap ' +
      'stroke-linejoin stroke-opacity text-align text-indent text-rendering text-shadow text-transform text-size-adjust ' +
      'visibility white-space-collapse word-break word-spacing writing-mode -webkit-font-smoothing -webkit-locale ' +
      '-webkit-tap-highlight-color -webkit-text-fill-color -webkit-text-stroke-color'
    ).split(' '),
  )

  const svgPaint = new Set(
    (
      'color fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit ' +
      'stroke-dasharray stroke-dashoffset stroke-opacity opacity stop-opacity stop-color flood-color flood-opacity ' +
      'lighting-color clip-rule clip-path mask filter marker-start marker-mid marker-end paint-order vector-effect'
    ).split(' '),
  )

  // A symbol is shared by all of its <use> instances. Copy its authored paint
  // declarations so inherit and currentColor still resolve at each instance.
  function writeSymbolRules(definitions, doc) {
    if (!definitions.length) return
    const rules = []
    let scope = 0
    function visit(list, elements) {
      for (const rule of list) {
        if (rule.type === 3) {
          if (!rule.media.length || window.matchMedia(rule.media.mediaText).matches)
            visitSheet(rule.styleSheet, elements)
          continue
        }
        if (rule.media && !window.matchMedia(rule.media.mediaText).matches) continue
        if (rule.type === 12 && !window.CSS.supports(rule.conditionText)) continue
        if (!rule.selectorText || !rule.style) {
          if (rule.cssRules) visit(rule.cssRules, elements)
          continue
        }
        const props = Array.from({ length: rule.style.length }, (_, i) => rule.style.item(i)).filter((prop) =>
          svgPaint.has(prop),
        )
        if (!props.length) continue
        let matched = false
        for (const { source, target } of elements) {
          try {
            if (!source.matches(rule.selectorText)) continue
          } catch {
            // Namespace-qualified stylesheet selectors are invalid in matches().
            break
          }
          matched = true
          target.setAttribute('data-capture-svg', String(scope))
          for (const prop of props) if (!source.hasAttribute(prop)) target.removeAttribute(prop)
          // Variables used in paint can themselves refer to other variables;
          // computed custom properties already contain their substituted value.
          for (const match of rule.style.cssText.matchAll(/var\(\s*(--[\w-]+)/g))
            target.style.setProperty(match[1], getComputedStyle(source).getPropertyValue(match[1]))
        }
        if (matched) {
          const paint = doc.createElement('span').style
          for (const prop of props)
            paint.setProperty(prop, rule.style.getPropertyValue(prop), rule.style.getPropertyPriority(prop))
          // Match again inside each <use> instance: a rule that required an
          // ancestor outside the symbol may not apply inside its shadow tree.
          rules.push(`:is(${rule.selectorText}):where([data-capture-svg="${scope}"]){${paint.cssText}}`)
        }
      }
    }
    function visitSheet(sheet, elements) {
      if (!sheet || sheet.disabled || (sheet.media?.length && !window.matchMedia(sheet.media.mediaText).matches)) return
      let list
      try {
        list = sheet.cssRules
      } catch {
        return
      }
      visit(list, elements)
    }
    const byRoot = new Map()
    for (const entry of definitions) {
      const root = entry.source.getRootNode()
      if (!byRoot.has(root)) byRoot.set(root, [])
      byRoot.get(root).push(entry)
    }
    for (const [root, elements] of byRoot) {
      scope++
      for (const sheet of [...root.styleSheets, ...(root.adoptedStyleSheets ?? [])]) visitSheet(sheet, elements)
    }
    if (rules.length) {
      const style = doc.createElement('style')
      style.textContent = rules.join('\n').replaceAll('<', '\\3c ')
      doc.head.append(style)
    }
  }

  function writeStyles(layers, doc, reference) {
    const defaults = new Map()
    const base = getComputedStyle(reference)
    const baseTyped = reference.computedStyleMap?.()
    const reset = doc.createElement('span').style
    for (const prop of base) {
      if (omitStyle(prop)) continue
      const value = styleValue(base, baseTyped, prop)
      defaults.set(prop, value)
      reset.setProperty(prop, inherited.has(prop) ? 'inherit' : value)
    }
    reset.setProperty('animation', 'none')
    reset.setProperty('transition', 'none')
    const rules = [
      `:where([data-capture-style]),:where([data-capture-before])::before,:where([data-capture-after])::after{${reset.cssText}}`,
    ]
    const parents = new WeakMap()
    const pseudos = new Map()
    for (const { source, target, computed, pseudo } of layers) {
      const typed = !pseudo && source.computedStyleMap?.()
      const parent = parents.get(pseudo ? target : target.parentElement)
      if (!pseudo) parents.set(target, { computed, typed })
      const declarations = doc.createElement('span').style
      for (const prop of computed) {
        if (omitStyle(prop) || prop.startsWith('animation-') || prop.startsWith('transition-')) continue
        const value = styleValue(computed, typed, prop)
        const baseline = inherited.has(prop)
          ? parent && styleValue(parent.computed, parent.typed, prop)
          : defaults.get(prop)
        if (value && value !== baseline) declarations.setProperty(prop, value)
      }
      // Flattening srcset to one URL drops its density descriptor. Preserve
      // the used width when the image relies on intrinsic sizing (e.g. 2x logos).
      if (
        !pseudo &&
        source instanceof HTMLImageElement &&
        source.naturalWidth > 1 &&
        (source.srcset || source.parentElement?.matches('picture:has(> source[srcset])')) &&
        typed?.get('width')?.toString() === 'auto' &&
        typed.get('height')?.toString() === 'auto'
      )
        declarations.width = computed.getPropertyValue('width')
      if (computed.position === 'fixed') {
        // A full-page frame has a taller viewport than the live browser.
        // Freeze used geometry so a pinned header or dialog keeps its size.
        declarations.position = 'absolute'
        declarations.inset = 'auto'
        declarations.top = computed.top
        declarations.left = computed.left
        declarations.width = computed.width
        declarations.height = computed.height
      } else if (computed.position === 'sticky') {
        declarations.position = 'relative'
        declarations.inset = 'auto'
      }
      const css = declarations.cssText
      if (!pseudo) {
        target.setAttribute('data-capture-style', '')
        if (css) target.setAttribute('style', css)
        continue
      }
      const attribute = 'data-capture-' + pseudo.slice(2)
      const key = pseudo + css
      let id = pseudos.get(key)
      if (id === undefined) {
        id = pseudos.size.toString(36)
        pseudos.set(key, id)
        rules.push(`[${attribute}="${id}"]${pseudo}{${css.replaceAll('<', '\\3c ')}}`)
      }
      target.setAttribute(attribute, id)
    }
    const sheet = doc.createElement('style')
    sheet.textContent = rules.join('\n')
    doc.head.append(sheet)
  }

  // Ordinary captures keep their styles on the layers. Only a capture over
  // budget needs its inline declarations indexed for storage in a stylesheet.
  function collectInlineStyles(doc) {
    const ids = new Map()
    const rules = []
    for (const el of doc.querySelectorAll('[data-capture-style][style]')) {
      const css = el.getAttribute('style')
      let id = ids.get(css)
      if (id === undefined) {
        id = ids.size.toString(36)
        ids.set(css, id)
        rules.push(`[data-capture-style="${id}"]{${css.replaceAll('<', '\\3c ')}}`)
      }
      el.removeAttribute('style')
      el.setAttribute('data-capture-style', id)
    }
    const style = doc.createElement('style')
    style.textContent = rules.join('\n')
    doc.head.append(style)
  }

  window.__doopCapture = (mode, frozenView) => {
    window.__doopCaptureCleanup?.()
    const host = document.createElement('div')
    host.style.cssText = 'position:fixed;inset:0;z-index:2147483647;pointer-events:none'
    const shadow = host.attachShadow({ mode: 'closed' })
    shadow.innerHTML =
      '<style>*{box-sizing:border-box}.frozen{position:fixed;inset:0;width:100%;height:100%;pointer-events:auto;touch-action:none;user-select:none}.box{position:fixed;border:2px solid #0177d3;background:#0177d312;pointer-events:none}.bar{position:fixed;top:16px;left:50%;transform:translateX(-50%);display:flex;align-items:center;gap:14px;max-width:calc(100vw - 32px);padding:12px 16px;background:#fdfdfd;color:#111;border-radius:10px;font:12px "Helvetica Neue",Helvetica,Arial,sans-serif;pointer-events:auto;box-shadow:0 12px 40px -10px #0003,0 0 0 1px #0000000f}button{margin-left:12px;padding:8px 12px;border:0;border-radius:6px;background:#191919;color:white;font:inherit;cursor:pointer}button:hover{background:#333}button:focus-visible{outline:2px solid #0177d3;outline-offset:3px}.brand{font-weight:600;border-right:1px solid #dcdcdc;padding-right:14px;white-space:nowrap}progress{display:block;width:100%;height:6px;margin-top:5px;accent-color:#0177d3}.close{background:#f0f0f0;color:#555}.close:hover{background:#e5e5e5}</style><div class="box"></div><div class="bar"><div class="brand">Doop Capture</div><div><span role="status" aria-live="polite"></span></div><button class="close" aria-label="Close capture">Close</button></div>'
    document.documentElement.append(host)
    const label = shadow.querySelector('[role=status]')
    const box = shadow.querySelector('.box')
    let selected
    let restoreScroll
    const cleanup = () => {
      restoreScroll?.()
      host.remove()
      document.removeEventListener('pointermove', move, true)
      document.removeEventListener('click', click, true)
      document.removeEventListener('keydown', key, true)
    }
    window.__doopCaptureCleanup = cleanup
    shadow.querySelector('button').onclick = cleanup
    const move = (event) => {
      if (event.target === host) return
      selected = sectionAt(event.target)
      const rect = selected.getBoundingClientRect()
      box.style.cssText = `left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px`
    }
    const key = (event) => {
      if (event.key === 'Escape') cleanup()
    }
    const visitOffscreenContent = async (pageHeight) => {
      const still = document.createElement('img')
      still.alt = ''
      still.draggable = false
      still.className = 'frozen'
      still.src = frozenView
      frozenView = null
      await still.decode()
      if (!host.isConnected) return
      still.addEventListener('wheel', (event) => event.preventDefault(), { passive: false })
      shadow.prepend(still)
      label.textContent = 'Loading offscreen content…'
      const { scrollX, scrollY, innerHeight } = window
      restoreScroll = () => {
        window.scrollTo({ left: scrollX, top: scrollY, behavior: 'instant' })
        restoreScroll = undefined
      }
      // Visit overlapping viewports so lazy loaders and intersection observers
      // can run. Bound the walk to the original page, even on infinite feeds.
      const distance = pageHeight - innerHeight
      const steps = Math.min(120, Math.ceil(distance / (innerHeight * 0.75)))
      const progress = document.createElement('progress')
      progress.setAttribute('aria-label', 'Page scan progress')
      progress.max = steps
      progress.value = 0
      label.after(progress)
      const settle = (ms) => new Promise((resolve) => window.setTimeout(resolve, ms))
      try {
        for (let step = 0; step <= steps; step++) {
          window.scrollTo({ left: scrollX, top: (distance * step) / steps, behavior: 'instant' })
          progress.value = step
          await settle(80)
          if (!host.isConnected) return
        }
      } finally {
        progress.remove()
        label.textContent = 'Preparing HTML…'
        restoreScroll?.()
        still.remove()
      }
      await settle(80)
      if (!host.isConnected) return
      // A snapshot freezes computed opacity and transforms. Give finite
      // entrance animations time to finish, without waiting on looping media.
      const animations = document
        .getAnimations()
        .filter(
          (animation) =>
            animation.playState === 'running' && Number.isFinite(animation.effect?.getComputedTiming().endTime),
        )
      if (animations.length)
        await Promise.race([Promise.allSettled(animations.map((animation) => animation.finished)), settle(1600)])
    }
    const capture = async (root) => {
      document.removeEventListener('pointermove', move, true)
      document.removeEventListener('click', click, true)
      box.style.display = 'none'
      label.textContent = 'Preparing HTML…'
      try {
        const pageHeight = document.documentElement.scrollHeight
        if (mode === 'page' && pageHeight > 100000)
          throw new Error('Capture dimensions are too large. Select a smaller section.')
        if (mode === 'page' && frozenView && pageHeight > window.innerHeight) {
          await visitOffscreenContent(pageHeight)
          if (!host.isConnected) return
        }
        const rect = root.getBoundingClientRect()
        const width = Math.max(1, Math.ceil(mode === 'page' ? document.documentElement.clientWidth : rect.width))
        const height = Math.max(1, Math.ceil(mode === 'page' ? document.documentElement.scrollHeight : rect.height))
        if (!Number.isInteger(width) || !Number.isInteger(height) || width > 30000 || height > 100000)
          throw new Error('Capture dimensions are too large. Select a smaller section.')
        let count = 0
        const doc = document.implementation.createHTMLDocument(document.title)
        const layers = []
        const svgReferences = new Set()
        const definitions = []
        const addStyle = (source, target, computed, pseudo = false) => {
          layers.push({ source, target, computed, pseudo })
        }
        const forbidden = /^(SCRIPT|STYLE|LINK|META|BASE|IFRAME|OBJECT|EMBED|NOSCRIPT|TEMPLATE|AUDIO|FOREIGNOBJECT)$/i
        const copy = (source, definition = false) => {
          if (source.nodeType === Node.TEXT_NODE) return document.createTextNode(source.textContent)
          if (!(source instanceof Element) || source === host || forbidden.test(source.tagName)) return null
          if (++count > 12000) throw new Error('Page is too complex. Capture a smaller section.')
          definition ||=
            source.namespaceURI === 'http://www.w3.org/2000/svg' && ['symbol', 'defs'].includes(source.localName)
          const computed = getComputedStyle(source)
          if (!definition && computed.display === 'none') return null
          const media = source.localName === 'video' || source.localName === 'canvas'
          const target = media ? mediaSnapshot(source) : doc.importNode(source, false)
          for (const attr of media ? [] : [...target.attributes]) {
            if (definition && svgPaint.has(attr.name)) continue
            if (
              source.localName === 'use' &&
              ['href', 'xlink:href'].includes(attr.name) &&
              attr.value.startsWith('#')
            ) {
              svgReferences.add(attr.value.slice(1))
              continue
            }
            if (
              ![
                'class',
                'id',
                'alt',
                'title',
                'viewBox',
                'd',
                'fill',
                'stroke',
                'xmlns',
                'width',
                'height',
                'cx',
                'cy',
                'r',
                'x',
                'y',
                'points',
                'transform',
                'rx',
                'ry',
                'x1',
                'x2',
                'y1',
                'y2',
                'stroke-width',
                'fill-rule',
                'clip-rule',
                'gradientUnits',
                'gradientTransform',
                'offset',
                'stop-color',
                'preserveAspectRatio',
                'role',
                'type',
              ].includes(attr.name)
            )
              target.removeAttribute(attr.name)
          }
          if (definition) {
            definitions.push({ source, target })
            const parentStyle = source.parentElement && getComputedStyle(source.parentElement)
            for (const prop of svgPaint) {
              // Capture computed differences too, including cross-origin CSS
              // whose rules Chrome won't expose. Presentation attributes sit
              // below the authored rules in the CSS cascade.
              const value = computed.getPropertyValue(prop)
              if (value && !target.hasAttribute(prop) && value !== parentStyle?.getPropertyValue(prop))
                target.setAttribute(prop, value)
              const inline = source.style.getPropertyValue(prop)
              if (inline) target.style.setProperty(prop, inline, source.style.getPropertyPriority(prop))
              for (const match of value.matchAll(/url\(["']?#([^)"']+)["']?\)/g)) svgReferences.add(match[1])
            }
          } else {
            addStyle(source, target, computed)
            if (!media && source.namespaceURI === 'http://www.w3.org/1999/xhtml') {
              for (const pseudo of ['::before', '::after']) {
                const generated = getComputedStyle(source, pseudo)
                if (
                  generated.content &&
                  generated.content !== 'none' &&
                  generated.content !== 'normal' &&
                  generated.display !== 'none'
                )
                  addStyle(source, target, generated, pseudo)
              }
            }
          }
          if (source instanceof HTMLImageElement) {
            const url = capturedImageUrl(source)
            if (url) target.src = url
            target.loading = 'eager'
          }
          if (source instanceof HTMLInputElement || source instanceof HTMLTextAreaElement) {
            target.value = ''
            target.removeAttribute('value')
            if (target instanceof HTMLInputElement) {
              target.checked = false
              target.indeterminate = false
            }
            target.textContent = ''
          } else if (!media)
            for (const child of source.shadowRoot?.childNodes ??
              (source.localName === 'slot' && source.assignedNodes().length
                ? source.assignedNodes({ flatten: true })
                : source.childNodes)) {
              const cloned = copy(child, definition)
              if (cloned) target.append(cloned)
            }
          return target
        }
        const clone = copy(root)
        if (!clone) throw new Error('This section cannot be captured.')
        const reference = document.createElement('span')
        reference.style.cssText = 'all:initial!important;direction:ltr!important;unicode-bidi:normal!important'
        shadow.append(reference)
        try {
          writeStyles(layers, doc, reference)
        } finally {
          reference.remove()
        }
        if (mode !== 'page') {
          clone.style.boxSizing = 'border-box'
          clone.style.width = width + 'px'
          clone.style.height = height + 'px'
          clone.style.margin = '0'
          clone.style.position = 'relative'
          clone.style.inset = 'auto'
        }
        doc.body.style.cssText = 'margin:0'
        const htmlStyle = getComputedStyle(document.documentElement)
        doc.documentElement.style.fontSize = htmlStyle.fontSize
        doc.documentElement.style.backgroundColor = htmlStyle.backgroundColor
        if (mode !== 'page') {
          for (let el = root.parentElement; el; el = el.parentElement) {
            const color = getComputedStyle(el).backgroundColor
            if (color && color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent') {
              doc.body.style.backgroundColor = color
              break
            }
          }
        }
        if (clone.tagName === 'BODY') doc.body.replaceWith(clone)
        else doc.body.append(clone)
        const symbols = doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
        for (const id of svgReferences) {
          const def = document.getElementById(id)
          if (def?.namespaceURI === symbols.namespaceURI && !doc.getElementById(id) && !symbols.getElementById(id)) {
            const symbol = copy(def, true)
            if (symbol) symbols.append(symbol)
          }
        }
        if (symbols.childElementCount) {
          symbols.setAttribute('width', '0')
          symbols.setAttribute('height', '0')
          symbols.style.position = 'absolute'
          doc.body.append(symbols)
        }
        writeSymbolRules(definitions, doc)
        if (document.fonts?.size) await captureFonts(doc, layers)
        if (!host.isConnected) return
        const serialize = () => '<!doctype html>' + doc.documentElement.outerHTML
        const encoder = new TextEncoder()
        let html = serialize()
        let stylesheet
        // Leave space for the importer's policy and asset link. A large
        // stylesheet travels separately on the clipboard, then to canvas storage.
        if (encoder.encode(html).length > 2_999_000) {
          collectInlineStyles(doc)
          html = serialize()
          if (encoder.encode(html).length > 2_999_000) {
            const sheets = [...doc.head.querySelectorAll('style')]
            stylesheet = sheets.map((sheet) => sheet.textContent).join('\n')
            for (const sheet of sheets) sheet.remove()
            html = serialize()
            if (encoder.encode(html).length > 2_999_000 || encoder.encode(stylesheet).length > 5_000_000)
              throw new Error('Capture is too large. Select a smaller section.')
          }
        }
        const prefix = stylesheet ? 'DOOP_CAPTURE_V2\n' : 'DOOP_CAPTURE_V1\n'
        const payload =
          prefix +
          JSON.stringify({ name: document.title.slice(0, 200) || 'Website capture', width, height, html, stylesheet })
        // A visible copy button provides a fresh gesture after capture and keeps failure recoverable.
        label.textContent = 'Ready. '
        const button = document.createElement('button')
        button.textContent = 'Copy to Doop'
        label.append(button)
        button.onclick = async () => {
          try {
            await navigator.clipboard.writeText(payload)
            label.textContent = 'Copied! Paste into your Doop canvas.'
          } catch {
            label.textContent = 'Clipboard denied. Keep this tab focused and capture again.'
          }
        }
      } catch (error) {
        label.textContent = error.message
      }
    }
    const click = (event) => {
      if (event.target === host || !selected) return
      event.preventDefault()
      event.stopImmediatePropagation()
      void capture(selected)
    }
    document.addEventListener('keydown', key, true)
    if (mode === 'page') void capture(document.body)
    else {
      label.textContent = 'Click a section to capture · Esc to cancel'
      document.addEventListener('pointermove', move, true)
      document.addEventListener('click', click, true)
    }
  }
})()
