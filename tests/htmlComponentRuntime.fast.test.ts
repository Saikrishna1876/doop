import { expect, expectTypeOf, it } from 'vitest'
import { slotFill } from '../shared/componentEngine.ts'
import type { RegisteredComponent } from '../shared/componentRuntime.ts'
import type { ComponentDef } from '../shared/components.ts'
import { blankComponent } from '../shared/framePipeline.ts'
import { restingHtml } from '../shared/frameRest.ts'
import { htmlComponentRuntime as runtime } from '../shared/htmlComponentRuntime.ts'

const button: ComponentDef = {
  ...blankComponent(() => 'cbutton001', { name: 'Button', by: 'Ada', now: 1 }),
  rev: 1,
  template:
    '<button data-doop-part="root"><b data-doop-part="text" data-doop-prop="label">Buy</b><i data-doop-part="icon" data-doop-slot="icon"></i></button>',
  props: [
    { name: 'label', type: 'text' },
    { name: 'tone', type: 'enum', options: ['blue', 'red'], default: 'blue' },
  ],
  slots: [{ name: 'icon', suggested: [] }],
  css: 'button { color: blue }',
  rawCss: '.btn { color: blue }',
  code: { path: 'Button.tsx' },
}
const resources = { components: [button], themes: [], tokens: [] }

it('adapts the existing prop, variant and keyed slot schema without treating a mapping as a React module', () => {
  const entry = runtime.inspect(button)
  expectTypeOf(entry).toExtend<RegisteredComponent>()
  expect(entry).toMatchObject({
    id: button.id,
    revision: 1,
    props: button.props,
    slots: button.slots,
    variants: [button.props[1]],
    implementation: { runtime: 'html', template: button.template, css: button.rawCss },
  })
  expect(entry.parts).toContainEqual({ key: 'text', tag: 'b', text_prop: 'label' })
  expect(entry.parts).toContainEqual({ key: 'icon', tag: 'i', slot: 'icon' })
})

it('resolves references and legacy expanded instances before composing shared CSS', () => {
  const html =
    '<html><head></head><body><doop-use component="cbutton001" id="abc123" label="Pay"></doop-use></body></html>'
  const source = restingHtml(html, resources.components)
  const expanded = runtime.resolve(source, resources, 'button')
  expect(expanded).toContain('>Pay</b>')
  expect(expanded).not.toContain(button.css)
  expect(runtime.renderStatic(expanded, resources)).toContain(button.css)
  expect(restingHtml(expanded, resources.components)).toBe(source)
  expectTypeOf(expanded).not.toExtend<Parameters<typeof runtime.resolve>[0]>()
})

const edit = {
  componentId: button.id,
  instanceId: 'abc123',
  revision: 1,
  property: 'label',
  expectedValue: 'Buy',
  expected: { kind: 'inherit' },
  next: { kind: 'literal', value: 'Buy' },
} as const
const use = '<doop-use component="cbutton001" id="abc123"></doop-use>'
const documentOf = (text: string) => restingHtml(text, resources.components)

it('patches only the addressed start tag without expanding siblings or interpreting script contents', () => {
  const others = Array.from({ length: 83 }, (_, index) => use.replace('abc123', String(index).padStart(6, '0'))).join(
    '',
  )
  const prefix = `<script>const example = '${use}'</script><!-- 🦖 -->${others}`
  const source = documentOf(prefix + use)
  const next = { kind: 'literal', value: 'Pay "<&\r\n' } as const
  const result = runtime.applyEdit(source, resources, { ...edit, next })
  expect(result).toEqual({
    kind: 'patch',
    required: [button],
    inverse: { ...edit, expected: next, expectedValue: next.value, next: edit.expected },
    reference: { before: use, after: use.replace('></doop-use>', ' label="Pay &quot;&lt;&amp;&#13;\n"></doop-use>') },
    source: prefix + use.replace('></doop-use>', ' label="Pay &quot;&lt;&amp;&#13;\n"></doop-use>'),
  })
  expectTypeOf<ReturnType<typeof runtime.renderStatic>>().not.toExtend<Parameters<typeof runtime.applyEdit>[0]>()
})

it('distinguishes a pin from inheritance, an empty literal and a reset after a default change', () => {
  const pinned = runtime.applyEdit(documentOf(use), resources, edit)
  if (pinned.kind !== 'patch') throw new Error(pinned.reason)
  const newer = {
    components: [{ ...button, rev: 2, template: button.template.replace('Buy', 'Subscribe') }],
    tokens: [],
    themes: [],
  }
  expect(runtime.resolve(pinned.source, newer, 'pinned')).toContain('>Buy</b>')
  expect(runtime.applyEdit(pinned.source, resources, edit).kind).toBe('conflict')
  const empty = { kind: 'literal', value: '' } as const
  const blank = runtime.applyEdit(pinned.source, newer, { ...edit, revision: 2, expected: edit.next, next: empty })
  if (blank.kind !== 'patch') throw new Error(blank.reason)
  expect(runtime.resolve(blank.source, newer, 'empty')).toContain('></b>')
  const reset = runtime.applyEdit(blank.source, newer, {
    ...edit,
    revision: 2,
    expected: empty,
    expectedValue: '',
    next: { kind: 'inherit' },
  })
  if (reset.kind !== 'patch') throw new Error(reset.reason)
  expect(reset.source).toBe(use)
  expect(runtime.resolve(reset.source, newer, 'reset')).toContain('>Subscribe</b>')
})

it('refuses stale, ambiguous or unsupported edits without an inferred rewrite', () => {
  const source = documentOf(use)
  expect(runtime.applyEdit(source, resources, { ...edit, revision: 0 }).kind).toBe('conflict')
  expect(runtime.applyEdit(documentOf(use + use), resources, edit).kind).toBe('conflict')
  expect(runtime.applyEdit(documentOf(use.replace(button.id, 'other')), resources, edit).kind).toBe('conflict')
  expect(runtime.applyEdit(documentOf(use.replace('id=', 'id="abc123" id=')), resources, edit).kind).toBe('unsupported')
  expect(runtime.applyEdit(source, resources, { ...edit, property: 'tone' }).kind).toBe('unsupported')
  expect(runtime.applyEdit(source, resources, { ...edit, property: 'unexpected' }).kind).toBe('unsupported')
  const unbound = { ...resources, components: [{ ...button, template: '<button>Buy</button>' }] }
  expect(runtime.applyEdit(source, unbound, edit).kind).toBe('unsupported')
  expect(runtime.applyEdit(documentOf(use.replace('</doop-use>', '')), resources, edit).kind).toBe('unsupported')
})

it('checks the same instance IDs inside template contents that the resolver expands', () => {
  const source = documentOf(`${use}<template><template>${use}</template></template>`)
  expect(runtime.resolve(source, resources, 'template').match(/data-doop-id="abc123"/g)).toHaveLength(2)
  expect(runtime.applyEdit(source, resources, edit).kind).toBe('conflict')

  const other = `<template>${use.replace('abc123', 'def456')}</template>`
  expect(runtime.applyEdit(documentOf(use + other), resources, edit)).toEqual({
    kind: 'patch',
    required: [button],
    inverse: { ...edit, expected: edit.next, expectedValue: edit.next.value, next: edit.expected },
    reference: { before: use, after: use.replace('></doop-use>', ' label="Buy"></doop-use>') },
    source: use.replace('></doop-use>', ' label="Buy"></doop-use>') + other,
  })
})

const withSlot = (inner: string) => use.replace('</doop-use>', inner + '</doop-use>')
const iconSlot = (inner: string) => slotFill('icon', 'icon', inner)

it('preserves the slot bytes and a later collaborator edit through a property change and undo', () => {
  const content = '<span class="symbol">★ &amp; ✦</span>'
  const next = { kind: 'literal', value: 'Order' } as const
  for (const inner of ['', content, '<!-- spacing -->  <b  class="x">Star</b>']) {
    const source = documentOf(withSlot(iconSlot(inner)))
    const changed = runtime.applyEdit(source, resources, { ...edit, next })
    if (changed.kind !== 'patch' || !changed.inverse) throw new Error(changed.kind)
    expect(changed.source).toBe(source.replace('id="abc123"', 'id="abc123" label="Order"'))
    expect(changed.reference).toEqual({ before: source, after: changed.source })
    const view = runtime.resolve(changed.source, resources, 'slots')
    expect(view).toContain('>Order</b>')
    if (inner === content) {
      expect(view).toContain(content)
      expect(restingHtml(view, resources.components)).toBe(changed.source)
    }
    const updated = iconSlot('<span>Updated by Ada</span>')
    const latest = documentOf(changed.source.replace(iconSlot(inner), updated))
    expect(runtime.applyEdit(latest, resources, changed.inverse)).toMatchObject({
      kind: 'patch',
      source: withSlot(updated),
    })
  }
})

it('refuses ambiguous slots, hidden components and bindings a filled slot would mask', () => {
  for (const inner of [
    'unassigned',
    '<template slot="unknown">Text</template>',
    '<template slot="icon" class="x"></template>',
    iconSlot('A') + iconSlot('B'),
    iconSlot(`<select>${use}</select>`),
    iconSlot('<b data-doop-instance="other">Copy</b>'),
    iconSlot('<template><b data-doop-component="other">Main</b></template>'),
    iconSlot('<b data-doop-lost-use="x">Lost</b>'),
  ])
    expect(runtime.applyEdit(documentOf(withSlot(inner)), resources, edit).kind).toBe('unsupported')
  // A valid placement reusing the owner's ID is an identity conflict.
  expect(runtime.applyEdit(documentOf(withSlot(iconSlot(use))), resources, edit).kind).toBe('conflict')
  const slot = '<i data-doop-part="icon" data-doop-slot="icon"></i>'
  const source = documentOf(withSlot(iconSlot('Mine')))
  for (const replacement of [
    slot + slot,
    slot.replace('part="icon"', 'part="text"'),
    slot.replace('slot="icon"', 'slot="other"'),
    `<span data-doop-if="tone=red">${slot}</span>`,
    `<span data-doop-prop="label">${slot}</span>`,
    slot.replace('</i>', '<span data-doop-prop="label">Hidden</span></i>'),
  ]) {
    const components = [{ ...button, template: button.template.replace(slot, replacement) }]
    expect(runtime.applyEdit(source, { ...resources, components }, edit).kind).toBe('unsupported')
  }
})
