import { markDesignHeadNode, isScriptMadeStyle } from './designHead'
import { syncCropVisibility } from './cropVisibility'
import { syncPathVisibility } from './paths'
import { replayScript } from './replay'
import { holdStill, releaseStill, vSheet } from './sheets'
import { rebaseStyleEdits } from './styles'

/* The parent posts HTML in and the runtime morphs the live DOM to match:
   only changed elements are touched, so updates render in place with no
   white reload flash. */

function syncAttrs(from: Element, to: Element): void {
  for (let i = from.attributes.length - 1; i >= 0; i--) {
    const name = from.attributes[i]!.name
    if (name === 'data-v-ran') continue
    if (!to.hasAttribute(name)) from.removeAttribute(name)
  }
  for (const a of to.attributes) {
    if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value)
  }
}

function isOpaque(el: Element): boolean {
  // subtrees we swap wholesale instead of walking
  const n = el.nodeName
  return n === 'STYLE' || n === 'TEXTAREA' || n === 'IFRAME' || el.namespaceURI !== 'http://www.w3.org/1999/xhtml'
}

function morphChildren(from: Node, to: Node): void {
  const head = from === document.head
  /* a script-made style the new HTML also holds (a copy saved before saves
     left them out, or pasted in) is the design's from now on, so the morph
     matches it rather than adding a second copy in front of it */
  if (head) {
    for (const node of from.childNodes) {
      if (isScriptMadeStyle(node) && [...to.childNodes].some((t) => t.isEqualNode(node))) markDesignHeadNode(node)
    }
  }
  /* the children the morph matches against: in the head, the script-made
     styles stand aside and stay where they are */
  const own = head ? [...from.childNodes].filter((n) => !isScriptMadeStyle(n)) : [...from.childNodes]
  const tc = to.childNodes
  let last: Node | null = null
  for (let i = 0; i < tc.length; i++) {
    const t = tc[i]!
    let f: Node | undefined = own[i]
    if (!f) {
      f = document.importNode(t, true)
      /* after the last matched node: ahead of the script-made styles, so the
         cascade keeps the order the scripts wrote them in */
      from.insertBefore(f, last ? last.nextSibling : from.firstChild)
    } else if (f.nodeType !== t.nodeType || (f.nodeType === 1 && f.nodeName !== t.nodeName)) {
      const fresh = document.importNode(t, true)
      from.replaceChild(fresh, f)
      f = fresh
    } else if (t.nodeType === 3 || t.nodeType === 8) {
      if (f.nodeValue !== t.nodeValue) f.nodeValue = t.nodeValue
    } else if (t.nodeType === 1) {
      const fe = f as Element
      const te = t as Element
      syncAttrs(fe, te)
      if (fe.nodeName === 'SCRIPT') {
        if (fe.textContent !== te.textContent) {
          fe.textContent = te.textContent
          fe.removeAttribute('data-v-ran') // changed script: re-execute
        }
      } else if (isOpaque(fe)) {
        if (fe.innerHTML !== te.innerHTML) fe.innerHTML = te.innerHTML
      } else {
        morphChildren(fe, te)
      }
    }
    if (head) markDesignHeadNode(f)
    last = f
  }
  for (let i = tc.length; i < own.length; i++) from.removeChild(own[i]!)
}

/* A classic head script normally runs before the parser reaches the body.
   Here the body is already laid out. Keep that layout available to scripts
   but don't paint it unstyled while they load. Never hide a painted design
   again on edits, or wait indefinitely for an unreachable host. */
let painted = false
const pending = new Set<HTMLScriptElement>()
let deadline: number | undefined

function reveal(): void {
  if (painted) return
  painted = true
  pending.clear()
  if (deadline !== undefined) {
    clearTimeout(deadline)
    vSheet?.deleteRule(0)
  }
}

function scriptDone(this: HTMLScriptElement): void {
  if (!pending.delete(this) || pending.size) return
  // Let load handlers and their mutation observers finish generating CSS.
  requestAnimationFrame(() => {
    if (!pending.size) reveal()
  })
}

function firstPaint(): void {
  if (painted || !vSheet) return
  for (const script of pending) {
    if (!script.isConnected) pending.delete(script)
  }
  if (!pending.size) {
    if (document.body.firstElementChild || deadline !== undefined) reveal()
    return
  }
  if (deadline !== undefined) return
  vSheet.insertRule('html:root{opacity:0!important;transition:none!important}', 0)
  deadline = window.setTimeout(reveal, 5000)
}

/* cloned/imported script nodes never execute — swap in fresh ones */
function activateScripts(): void {
  for (const old of document.querySelectorAll('script:not([data-v-ran]):not([data-v-boot])')) {
    if (old === replayScript) continue
    const s = document.createElement('script')
    for (const attr of old.attributes) s.setAttribute(attr.name, attr.value)
    s.textContent = old.textContent
    s.setAttribute('data-v-ran', '1')
    /* An external script can start observing after the whole design is in
       place. Give document observers a child-list change on first load so
       they can generate styles without waiting for the next edit. */
    if (s.src) {
      if (
        !painted &&
        document.head.contains(old) &&
        !s.hasAttribute('async') &&
        !s.defer &&
        !s.noModule &&
        (!s.type || /^(text|application)\/(java|ecma)script$/i.test(s.type))
      ) {
        pending.add(s)
        s.addEventListener('load', scriptDone, { once: true })
        s.addEventListener('error', scriptDone, { once: true })
      }
      s.addEventListener(
        'load',
        () => {
          if (s.isConnected) document.head.appendChild(document.createComment('')).remove()
        },
        { once: true },
      )
    }
    old.parentNode!.replaceChild(s, old)
  }
  firstPaint()
}

export function render(html: string): void {
  holdStill()
  try {
    morph(html)
  } finally {
    releaseStill()
  }
}

function morph(html: string): void {
  let doc: Document | undefined
  try {
    doc = new DOMParser().parseFromString(html, 'text/html')
    syncAttrs(document.documentElement, doc.documentElement)
    /* the body's own attributes carry whole design systems (<body class="glaze">
       with every rule scoped under .glaze) — morphing only its children left
       those designs unstyled on the canvas */
    syncAttrs(document.body, doc.body)
    morphChildren(document.head, doc.head)
    morphChildren(document.body, doc.body)
    activateScripts()
    syncPathVisibility()
    syncCropVisibility(true)
  } catch {
    if (doc) {
      document.documentElement.innerHTML = doc.documentElement.innerHTML
      for (const node of document.head.childNodes) markDesignHeadNode(node)
    }
  }
  rebaseStyleEdits()
}
