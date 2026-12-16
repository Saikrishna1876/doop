import { activeEl } from './textSelection'
import { isLocked, LOCKED } from './dom'
import { DOOP_ATTR } from '../../shared/doopAttrs'

export function hasOwnText(el: Element): boolean {
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 3 && n.nodeValue!.replace(/[\s ]+/g, '')) return true
  }
  return false
}

/* nearest ancestor (incl. self) that directly contains visible text */
export function candidate(start: EventTarget | Node | null): HTMLElement | null {
  const node = start as Node | null
  let el = (node && node.nodeType === 3 ? node.parentElement : node) as HTMLElement | null
  if (isLocked(el)) return null
  if (activeEl && activeEl.contains(el)) return activeEl
  const root = el && el.closest<HTMLElement>(`[${DOOP_ATTR.text}],[${DOOP_ATTR.drawing}="text"]`)
  if (root && !root.querySelector(LOCKED)) return root
  while (el && el !== document.body && el !== document.documentElement) {
    if (hasOwnText(el)) {
      // Inline formatting belongs to its surrounding text block on re-entry.
      while (
        el.parentElement &&
        el.parentElement !== document.body &&
        getComputedStyle(el).display === 'inline' &&
        !el.parentElement.querySelector(LOCKED)
      )
        el = el.parentElement
      if (el.tagName === 'LI') {
        const list = el.closest<HTMLElement>('ul,ol')
        return list && !list.querySelector(LOCKED) ? list : el
      }
      return el
    }
    el = el.parentElement
  }
  return null
}
