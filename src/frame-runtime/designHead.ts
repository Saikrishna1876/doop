/* Head nodes the design's own HTML put there. Anything else in the head is a
   style a design script wrote itself (Tailwind's Play CDN, a CSS-in-JS
   library): it is made once, so a morph that took it out left the design
   unstyled for good. */
const designHead = new WeakSet<Node>()

export function markDesignHeadNode(node: Node): void {
  designHead.add(node)
}

/** a <style> or <link> a design script added to the head, not the design's
 *  own nor one of the runtime's (marked data-v-*) */
export function isScriptMadeStyle(node: Node): boolean {
  if (designHead.has(node) || (node.nodeName !== 'STYLE' && node.nodeName !== 'LINK')) return false
  for (const a of (node as Element).attributes) if (a.name.startsWith('data-v-')) return false
  return true
}
