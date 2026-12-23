import { DOOP_ATTR } from '../../shared/doopAttrs'

// The frame previews paint on the same shapes the linked editor saves.
// Definition trees (masks, filters, etc.) are never paint targets.
export const VECTOR_PAINT = ['fill', 'fill-opacity', 'stroke', 'stroke-width', 'stroke-opacity']
const VECTOR_SHAPE = /^(path|rect|circle|ellipse|line|polyline|polygon)$/
const VECTOR_SKIP =
  /^(defs|clippath|mask|symbol|pattern|marker|lineargradient|radialgradient|filter|foreignobject|text)$/

export function vectorShapes(el: Element | null): SVGElement[] {
  if (!el || el.namespaceURI !== 'http://www.w3.org/2000/svg') return []
  const tag = el.tagName.toLowerCase()
  if (VECTOR_SHAPE.test(tag)) return [el as SVGElement]
  if (tag !== 'svg' && tag !== 'g') return []
  const shapes: SVGElement[] = []
  ;(function walk(node: Element) {
    for (let c = node.firstElementChild; c; c = c.nextElementSibling) {
      const name = c.tagName.toLowerCase()
      if (VECTOR_SHAPE.test(name)) shapes.push(c as SVGElement)
      else if (!VECTOR_SKIP.test(name) && !(c.hasAttribute && c.hasAttribute(DOOP_ATTR.defs))) walk(c)
    }
  })(el)
  return shapes
}
