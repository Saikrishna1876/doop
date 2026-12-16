import { describe, expect, it } from 'vitest'
import { contextOfDefs, expandUses, tagBalance, unclosedUses } from '../server/componentEngine.ts'
import type { ComponentDef } from '../shared/components.ts'

/**
 * Markup written inside an attribute's value is text of the attribute, never a tag, a comment or
 * a `<doop-use>`. The engine found comments with a pattern that did not know where attribute
 * values are, so a `<!--` in one (a title, alt text, an override's JSON) opened a "comment" that
 * ran to the next real `-->` and hid the instances in between. Found by a one-off fast-check run
 * over generated documents (seed in the pull request that added these).
 */

const badge = {
  id: 'cbadge0000',
  name: 'Badge',
  description: '',
  template: '<span class="badge">New</span>',
  css: '',
  rawCss: '',
  head: [],
  props: [],
  slots: [],
  rev: 1,
  mainFrameId: null,
  history: [],
  createdAt: 0,
  updatedAt: 0,
  updatedBy: 'test',
} satisfies ComponentDef

function expand(html: string) {
  const ctx = contextOfDefs(() => [badge])
  const out = expandUses(html, ctx, [], 0, { final: true })
  return { out, issues: ctx.issues.map((issue) => issue.code), balance: tagBalance(html) }
}

const USE = `<doop-use component="${badge.id}"></doop-use>`
const balanced = { 'doop-use': { net: 0, low: 0 }, template: { net: 0, low: 0 } }

describe('markup inside an attribute value', () => {
  it('does not hide the instances after a <!-- in an attribute', () => {
    const { out, issues } = expand(`<p title="<!--">x</p>${USE}<!-- note -->`)
    expect(out).toContain('class="badge"')
    expect(out).not.toContain('<doop-use')
    expect(issues).toEqual([])
  })

  it('reads an instance whose own attribute holds <!-- to its end tag', () => {
    const html = `<doop-use component="${badge.id}" data-x="<!--"></doop-use><p>after</p><!-- note -->`
    const { out, issues, balance } = expand(html)
    expect(out).not.toContain('</doop-use>')
    expect(issues).toEqual([])
    expect(balance).toEqual(balanced)
  })

  it('reports no unclosed <doop-use> for one written as attribute text', () => {
    const html = '<div title="<doop-use>"></div>'
    expect(expand(html)).toMatchObject({ out: html, issues: [], balance: balanced })
    expect(unclosedUses(html)).toEqual([])
  })

  it('reports none for two of them either', () => {
    const html = '<div title="<doop-use>"><div title="<doop-use>"></div></div>'
    expect(expand(html)).toMatchObject({ out: html, issues: [], balance: balanced })
    expect(unclosedUses(html)).toEqual([])
  })

  it('still reports a <doop-use> whose own tag never ends', () => {
    const html = `<p>x</p><doop-use component="${badge.id}" title="oops></doop-use>`
    expect(expand(html).issues).toEqual(['unclosed_use'])
  })

  it('still treats a <!-- in a script as script text', () => {
    const { out, issues } = expand(`<script>const s = "<!--"</script>${USE}<!-- end -->`)
    expect(out).toContain('class="badge"')
    expect(issues).toEqual([])
  })
})
