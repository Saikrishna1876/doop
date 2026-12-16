import { styleTarget } from './dom'

let cropEditingTarget: { selector: string; kind: 'img' | 'background' } | null = null
/** Original inline `background-image` saved while hiding a background in crop mode
 *  (needed because an inline `!important` declaration outranks stylesheet rules). */
let hiddenCropBg: { el: HTMLElement; value: string; priority: string } | null = null

function restoreBackgroundImage(el: HTMLElement, value: string, priority: string): void {
  if (value) el.style.setProperty('background-image', value, priority)
  else el.style.removeProperty('background-image')
  if (!el.getAttribute('style')) el.removeAttribute('style')
}

function restoreLiveCropBg(): void {
  if (!hiddenCropBg) return
  const { el, value, priority } = hiddenCropBg
  hiddenCropBg = null
  restoreBackgroundImage(el, value, priority)
}

/** Restore any temporarily hidden inline `background-image` on a serialized clone. */
export function restoreCropBgInClone(root: HTMLElement): void {
  /* the hidden background may be the root's own (a background on `html`) */
  const marked = root.matches('[data-v-crop-bg-hidden]')
    ? root
    : root.querySelector<HTMLElement>('[data-v-crop-bg-hidden]')
  if (marked && hiddenCropBg) {
    restoreBackgroundImage(marked, hiddenCropBg.value, hiddenCropBg.priority)
  }
}

export function syncCropVisibility(afterMorph = false): void {
  if (afterMorph) hiddenCropBg = null
  else restoreLiveCropBg()
  document.querySelectorAll('[data-v-crop-hidden]').forEach((el) => {
    el.removeAttribute('data-v-crop-hidden')
  })
  document.querySelectorAll('[data-v-crop-bg-hidden]').forEach((el) => {
    el.removeAttribute('data-v-crop-bg-hidden')
  })
  if (!cropEditingTarget) return
  const el = styleTarget(cropEditingTarget.selector)
  if (!el) return
  if (cropEditingTarget.kind === 'img') {
    el.setAttribute('data-v-crop-hidden', '')
  } else {
    hiddenCropBg = {
      el,
      value: el.style.getPropertyValue('background-image'),
      priority: el.style.getPropertyPriority('background-image'),
    }
    el.setAttribute('data-v-crop-bg-hidden', '')
    el.style.setProperty('background-image', 'none', 'important')
  }
}

export function setCropEditing(selector: string | null, kind: 'img' | 'background' = 'img'): void {
  cropEditingTarget = selector ? { selector, kind } : null
  syncCropVisibility()
}
