import { DOOP_ATTR } from '../../shared/doopAttrs'

export function prepareText(el: Element): void {
  // Pre-wrapped newlines are separate visual lines, but native list commands
  // only understand DOM line breaks. Convert before editing/undo begins.
  if (!getComputedStyle(el).whiteSpace.startsWith('pre')) return
  const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const nodes: Node[] = []
  while (walker.nextNode()) nodes.push(walker.currentNode)
  nodes.forEach((node) => {
    if (node.nodeValue!.indexOf('\n') === -1 || !getComputedStyle(node.parentElement!).whiteSpace.startsWith('pre'))
      return
    const fragment = document.createDocumentFragment()
    node.nodeValue!.split('\n').forEach((line, index) => {
      if (index) fragment.appendChild(document.createElement('br'))
      fragment.appendChild(document.createTextNode(line))
    })
    node.parentNode!.replaceChild(fragment, node)
  })
}

/* What a <div> in the paragraph's place would render differently: the
   paragraph's computed longhands that a probe div with the same attributes,
   put beside it for the measurement, does not share (its default margins,
   whatever p rules gave it). Box sizes follow from content and are skipped. */
export function paragraphStyleDiff(paragraph: Element): Record<string, string> {
  const probe = document.createElement('div')
  Array.prototype.forEach.call(paragraph.attributes, (attr: Attr) => {
    probe.setAttribute(attr.name, attr.value)
  })
  paragraph.parentNode!.insertBefore(probe, paragraph.nextSibling)
  const was = getComputedStyle(paragraph)
  const would = getComputedStyle(probe)
  const diff: Record<string, string> = {}
  for (let i = 0; i < was.length; i++) {
    const name = was[i]!
    if (/^(--|-webkit-|width$|height$|inline-size$|block-size$|.*-origin$)/.test(name)) continue
    const value = was.getPropertyValue(name)
    if (value && would.getPropertyValue(name) !== value) diff[name] = value
  }
  probe.remove()
  return diff
}

/* Browsers allow block children in an editable <p>, but HTML parsing ejects
   them on reload: a paragraph holding a list becomes a <div> that renders
   the same, carrying the styles the paragraph owed to its tag inline. */
export function normalizeTextParagraph<T extends Element>(
  paragraph: T,
  diff: Record<string, string>,
): T | HTMLDivElement {
  if (paragraph.tagName !== 'P' || !paragraph.querySelector('ul,ol,div,p')) return paragraph
  const block = document.createElement('div')
  Array.prototype.forEach.call(paragraph.attributes, (attr: Attr) => {
    block.setAttribute(attr.name, attr.value)
  })
  for (const name in diff) if (!block.style.getPropertyValue(name)) block.style.setProperty(name, diff[name]!)
  while (paragraph.firstChild) block.appendChild(paragraph.firstChild)
  paragraph.replaceWith(block)
  return block
}

export function serializeText(root: Element): void {
  // Normalize the saved clone while native undo is active; deactivate
  // reconciles the live host when the editing session ends.
  const live = document.querySelectorAll(`p[${DOOP_ATTR.text}]`)
  root.querySelectorAll(`p[${DOOP_ATTR.text}]`).forEach((paragraph, index) => {
    if (paragraph.querySelector('ul,ol,div,p')) normalizeTextParagraph(paragraph, paragraphStyleDiff(live[index]!))
  })
}
