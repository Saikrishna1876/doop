import type { ElementInfo } from '../lib/frameBridge'
import { isFrameAssetPath } from '../../shared/frameAssetUrls'
import { viewX } from './bleed'
import { isLocked, styleTarget } from './dom'
import { px } from './cssValues'
import { candidate, postEdited } from './edit'
import { cssPath, designRect, ownRotation, renderedBox, renderScale } from './geometry'
import { endStyleEdit, flushStyleSave, styleEdit } from './styles'
import type { Rect, Size } from './types'

/* Image fills: an <img>, or one CSS background image, which the Design
   panel shows and replaces, and which crop mode adjusts. */

export type ImageFill = NonNullable<ElementInfo['image']>

/* The bootstrap inherits the canvas URL before a design puts its own base in the frame. */
const assetOrigin = new URL(document.baseURI).origin

export interface ImageCropTarget {
  selector: string
  kind: 'img' | 'background'
  src: string
  size: string
  repeat: string
  position: string
  viewBox?: string
  rect: Rect
  box: Size
  /** Inset from the border-box to where the image actually paints (content-box for <img>, background-origin for background). */
  boxInset: { top: number; right: number; bottom: number; left: number }
  rotation: number
  borderRadius: string
  opacity: number
  naturalWidth: number | null
  naturalHeight: number | null
}

export type ImageCropQuery = { selector: string } | { selector?: undefined; x: number; y: number }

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

export function imageFill(el: Element, cs: CSSStyleDeclaration): ImageFill | null {
  if (el.tagName === 'IMG') {
    const img = el as HTMLImageElement
    const rawViewBox = cs.getPropertyValue('object-view-box') || img.style.getPropertyValue('object-view-box')
    const viewBox = rawViewBox && rawViewBox !== 'none' ? rawViewBox : undefined
    return {
      kind: 'img',
      src: img.currentSrc || img.src || '',
      size: cs.objectFit,
      repeat: 'no-repeat',
      position: cs.objectPosition || img.style.objectPosition || '50% 50%',
      ...(viewBox ? { viewBox } : {}),
    }
  }
  // A single CSS image fill; leave gradients and layered backgrounds intact.
  const match = cs.backgroundImage.match(/^url\("([^"]*)"\)$/)
  return match
    ? {
        kind: 'background',
        src: match[1]!,
        size: cs.backgroundSize,
        repeat: cs.backgroundRepeat,
        position: cs.backgroundPosition || (el as HTMLElement).style.backgroundPosition || '0% 0%',
      }
    : null
}

export function imageCropTarget(query: ImageCropQuery): ImageCropTarget | null {
  let el: HTMLElement | null = null
  let selector: string | null = null
  if ('selector' in query && query.selector) {
    el = styleTarget(query.selector)
    selector = query.selector
  } else if ('x' in query && typeof query.x === 'number' && typeof query.y === 'number') {
    const hit = document.elementsFromPoint(viewX(query.x), viewX(query.y))[0] as HTMLElement | undefined
    if (!hit || isLocked(hit)) return null
    if (hit.tagName !== 'IMG' && candidate(hit)) return null
    el = hit
    selector = hit === document.documentElement ? 'html' : hit === document.body ? 'body' : cssPath(hit)
  }
  if (!el || !selector || isLocked(el)) return null
  const cs = getComputedStyle(el)
  const fill = imageFill(el, cs)
  if (!fill || !fill.src) return null
  const isRoot = el === document.documentElement || el === document.body
  const rect: Rect = isRoot
    ? { x: 0, y: 0, width: document.documentElement.clientWidth, height: document.documentElement.clientHeight }
    : designRect(el)
  if (rect.width <= 0 || rect.height <= 0) return null
  const box = isRoot
    ? { width: rect.width, height: rect.height }
    : (renderedBox(el, rect) ?? { width: rect.width, height: rect.height })
  const scale = isRoot ? { x: 1, y: 1 } : renderScale(el, rect)
  const origin = fill.kind === 'img' ? 'content-box' : cs.backgroundOrigin || 'padding-box'
  const num = (v: string) => parseFloat(v) || 0
  const includeBorder = !isRoot && origin !== 'border-box'
  const includePadding = !isRoot && origin === 'content-box'
  const rawInset = {
    top: ((includeBorder ? num(cs.borderTopWidth) : 0) + (includePadding ? num(cs.paddingTop) : 0)) * scale.y,
    right: ((includeBorder ? num(cs.borderRightWidth) : 0) + (includePadding ? num(cs.paddingRight) : 0)) * scale.x,
    bottom: ((includeBorder ? num(cs.borderBottomWidth) : 0) + (includePadding ? num(cs.paddingBottom) : 0)) * scale.y,
    left: ((includeBorder ? num(cs.borderLeftWidth) : 0) + (includePadding ? num(cs.paddingLeft) : 0)) * scale.x,
  }
  const boxInset =
    rawInset.left + rawInset.right < box.width - 1 && rawInset.top + rawInset.bottom < box.height - 1
      ? rawInset
      : { top: 0, right: 0, bottom: 0, left: 0 }
  const rotation = isRoot ? 0 : ownRotation(el) || 0
  const parsedOpacity = parseFloat(cs.opacity)
  const img = fill.kind === 'img' ? (el as HTMLImageElement) : null
  return {
    selector,
    kind: fill.kind,
    src: fill.src,
    size: fill.size,
    repeat: fill.repeat,
    position: fill.position,
    ...(fill.viewBox ? { viewBox: fill.viewBox } : {}),
    rect,
    box,
    boxInset,
    rotation,
    borderRadius: cs.borderRadius || '0px',
    opacity: Number.isFinite(parsedOpacity) ? parsedOpacity : 1,
    naturalWidth: img && img.naturalWidth > 0 ? img.naturalWidth : null,
    naturalHeight: img && img.naturalHeight > 0 ? img.naturalHeight : null,
  }
}

function preserveImageSize(el: HTMLImageElement, cs: CSSStyleDeclaration): void {
  // Keep the old intrinsic inputs, not the flex/grid layout's used size.
  // This also works without Typed OM and leaves authored widths, heights,
  // flex factors and responsive constraints in charge of the actual box.
  // Already size-contained images (including earlier replacements) do not
  // derive their layout from the file, so keep their existing overrides.
  const contain = cs.contain
  if (!el.naturalWidth || !el.naturalHeight || contain === 'strict' || contain.split(' ').indexOf('size') !== -1) return
  let ratio = cs.aspectRatio
  if (ratio.indexOf('auto') !== -1) {
    ratio = el.naturalWidth + ' / ' + el.naturalHeight
    // A natural ratio applies to the content box; a CSS ratio follows
    // box-sizing. Preserve the current outer ratio for padded border boxes.
    if (cs.boxSizing === 'border-box' && Number(px(cs.width)) > 0 && Number(px(cs.height)) > 0)
      ratio = px(cs.width) + ' / ' + px(cs.height)
  }
  el.style.setProperty('aspect-ratio', ratio, 'important')
  el.style.setProperty('contain-intrinsic-size', el.naturalWidth + 'px ' + el.naturalHeight + 'px', 'important')
  el.style.setProperty(
    'contain',
    contain === 'none' ? 'size' : contain === 'content' ? 'size layout style paint' : contain + ' size',
    'important',
  )
}

export function replaceImage(
  selector: unknown,
  expected: Partial<ImageFill> | null | undefined,
  url: unknown,
): boolean {
  const el = styleTarget(selector)
  if (!el || isLocked(el) || !expected || typeof url !== 'string' || !url) return false
  const cs = getComputedStyle(el)
  const image = imageFill(el, cs)
  if (!image || image.kind !== expected.kind || image.src !== expected.src) return false
  if (styleEdit) endStyleEdit(styleEdit.selector, false)
  flushStyleSave()
  const src = isFrameAssetPath(url) && document.querySelector('base[href]') ? assetOrigin + url : url
  if (image.kind === 'img') {
    const img = el as HTMLImageElement
    preserveImageSize(img, cs)
    img.removeAttribute('srcset')
    img.removeAttribute('sizes')
    if (img.parentElement && img.parentElement.tagName === 'PICTURE') {
      img.parentElement.querySelectorAll('source').forEach((source) => {
        source.remove()
      })
    }
    img.src = src
  } else {
    el.style.setProperty('background-image', 'url(' + JSON.stringify(src) + ')', 'important')
  }
  postEdited(true)
  return true
}
