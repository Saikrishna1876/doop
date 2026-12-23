// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { choiceDefault, type ComponentDef } from '../shared/components'
import type { Frame } from '../shared/types'

const mocks = vi.hoisted(() => ({
  capture: vi.fn(),
  requestFlyTo: vi.fn(),
  undeleteComponent: vi.fn(),
  changeInstances: vi.fn(),
  notices: [] as string[],
  components: [] as ComponentDef[],
  frames: [] as unknown[],
  canEdit: true,
  writer: undefined as string | undefined,
  editProperty: vi.fn(),
}))
vi.mock('../src/lib/posthog', () => ({ posthog: { capture: mocks.capture } }))
vi.mock('../src/lib/api', () => ({
  ApiError: class extends Error {
    status = 409
  },
  api: {
    editProperty: mocks.editProperty,
    undeleteComponent: mocks.undeleteComponent,
    changeInstances: mocks.changeInstances,
  },
  errorMessage: (_error: unknown, fallback: string) => fallback,
}))
vi.mock('../src/lib/history', () => ({ recordCreate: () => {}, recordUpdate: () => {}, recordUpdates: () => {} }))
vi.mock('../src/lib/ws', () => ({ loadFramePages: async () => {} }))
vi.mock('../src/lib/store', () => {
  const state = {
    stalePages: {},
    pendingFrames: {},
    streams: {},
    get canvas() {
      return { id: 'canvas1', propertyWriter: mocks.writer, components: mocks.components, frames: mocks.frames }
    },
    pushNotice: (text: string) => mocks.notices.push(text),
    select: () => {},
    requestFlyTo: mocks.requestFlyTo,
    setComponentLocal: () => {},
    upsertFrame: () => {},
    setSelectedElement: () => {},
  }
  const useStore = Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state })
  return { useStore, canEditOpenCanvas: () => mocks.canEdit, pickedSelectors: () => [] }
})
import { ApiError } from '../src/lib/api'
import { editorSession } from '../src/lib/editorSession'
import {
  componentContextOf,
  isOuterInstance,
  instanceResetTarget,
  simplePropertyTarget,
  bindingDefaults,
} from '../src/lib/components'
import { ComponentSection, ResetPropertyButton } from '../src/components/ComponentSection'
;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

/* The Design panel on an instance whose component was deleted: it says so, and offers the
   two ways out (restore the component, detach this instance) instead of its props. */

let root: Root
let container: HTMLDivElement

const def = (over: Partial<ComponentDef> = {}): ComponentDef => ({
  id: 'cbutton',
  name: 'Button',
  description: '',
  template: '<button data-doop-part="r"><span data-doop-part="l" data-doop-prop="label">Buy</span></button>',
  css: '',
  rawCss: '',
  head: [],
  props: [{ name: 'label', type: 'text' }],
  slots: [],
  rev: 1,
  mainFrameId: 'main1',
  history: [],
  createdAt: 1,
  updatedAt: 1,
  updatedBy: 'Tester',
  ...over,
})

const frame = {
  id: 'frame1',
  canvasId: 'canvas1',
  name: 'Page',
  html: '<!doctype html><html><head></head><body><button data-doop-part="r" data-doop-instance="cbutton" data-doop-rev="1" data-doop-id="inst01"><span data-doop-part="l">Buy</span></button></body></html>',
} as unknown as Frame

const button = (label: string) =>
  Array.from(document.querySelectorAll('button')).find(
    (b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === label,
  )

function render() {
  act(() =>
    root.render(
      <ComponentSection
        frame={frame}
        context={componentContextOf(frame.html, "[data-doop-id='inst01']", mocks.components)}
      />,
    ),
  )
}

beforeEach(() => {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  mocks.frames = [frame]
  mocks.capture.mockClear()
  mocks.requestFlyTo.mockClear()
  mocks.canEdit = true
  mocks.writer = undefined
  mocks.editProperty.mockReset()
  mocks.notices.length = 0
  mocks.undeleteComponent.mockReset()
  mocks.changeInstances.mockReset()
})

afterEach(() => {
  act(() => root.unmount())
  editorSession().dispose()
  container.remove()
})

it('shows an instance of a component in use with its props', () => {
  mocks.components = [def()]
  render()
  expect(container.textContent).toContain('Button')
  expect(container.textContent).not.toContain('Main component deleted')
  expect(container.querySelector('[data-slot="deleted-component"]')).toBeNull()
  expect(container.textContent).toContain('label')
})

it('marks the Go to main click in Replay without tracking renders or sending the component name', () => {
  mocks.writer = 'server'
  mocks.components = [def()]
  mocks.frames.push({ ...frame, id: 'main1' })
  render()
  expect(mocks.capture).not.toHaveBeenCalled()
  act(() => button('Go to main')!.click())
  expect(mocks.requestFlyTo).toHaveBeenCalledWith('main1')
  expect(mocks.capture).toHaveBeenCalledExactlyOnceWith('component_interacted', { action: 'go_to_main' })
})

it('says the main component was deleted, and offers Restore and Detach instead of props', async () => {
  mocks.components = [def({ status: 'deleted', deletedAt: 5, deletedBy: 'Tester' })]
  mocks.undeleteComponent.mockResolvedValue({ component: def(), main: 'kept' })
  mocks.changeInstances.mockResolvedValue({ frame, missing: [] })
  render()
  expect(container.querySelector('[data-slot="deleted-component"]')).not.toBeNull()
  expect(container.textContent).toContain('Main component deleted')
  expect(container.querySelectorAll('input, textarea')).toHaveLength(0)

  await act(async () => {
    button('Restore component')!.click()
    await Promise.resolve()
  })
  expect(mocks.undeleteComponent).toHaveBeenCalledWith('canvas1', 'cbutton')
  expect(mocks.notices).toEqual(['“Button” restored'])

  await act(async () => {
    button('Detach')!.click()
    await Promise.resolve()
  })
  expect(mocks.changeInstances).toHaveBeenCalledWith('frame1', [{ instanceId: 'inst01', detach: true }])
  expect(mocks.capture.mock.calls).toEqual([
    ['component_interacted', { action: 'restore' }],
    ['component_interacted', { action: 'detach' }],
  ])
})

it('offers nothing to someone who can only look', () => {
  mocks.components = [def({ status: 'deleted', deletedAt: 5, deletedBy: 'Tester' })]
  mocks.canEdit = false
  render()
  expect(container.textContent).toContain('Main component deleted')
  expect(button('Restore component')).toBeUndefined()
  expect(button('Detach')).toBeUndefined()
})

it('only guards choices with a valid default and reversible prior assignment', () => {
  const tone = { name: 'tone', type: 'enum' as const, options: ['solid', 'ghost'] }
  expect(choiceDefault(tone, 'ghost')).toBeUndefined()
  expect(choiceDefault({ ...tone, default: 'missing' }, 'ghost')).toBeUndefined()
  expect(choiceDefault({ ...tone, default: 'solid' }, 'retired')).toBeUndefined()
  expect(choiceDefault({ ...tone, default: 'solid' }, 'ghost')).toBe('solid')
  const visible = { name: 'visible', type: 'boolean' as const, default: 'false' }
  expect(choiceDefault(visible, 'yes')).toBeUndefined()
  expect(choiceDefault(visible, 'true')).toBe('false')
})

it('only chooses an unambiguous text binding for guarded labels', () => {
  const text = '<span data-doop-prop="label">One</span>'
  const attr = '<a data-doop-prop="title:label">Two</a>'
  const sibling = '<span data-doop-prop="label">Three</span>'
  expect(bindingDefaults(def({ template: text })).get('label')).toBe('One')
  for (const template of [text + sibling, attr + text, text + attr, text + attr + sibling])
    expect(bindingDefaults(def({ template })).has('label')).toBe(false)
})

it('reads one raw URL per property and distinguishes missing attributes from empty ones', () => {
  const read = (template: string) =>
    bindingDefaults(
      def({
        template,
        props: [
          { name: 'url', type: 'link' },
          { name: 'art', type: 'image' },
        ],
      }),
    )
  expect(read('<a href="/one?x=1&amp;y=2" data-doop-prop="href:url"><img src="" data-doop-prop="art"></a>')).toEqual(
    new Map([
      ['url', '/one?x=1&y=2'],
      ['art', ''],
    ]),
  )
  expect(read('<img data-doop-prop="src:art">').get('art')).toBeNull()
  for (const template of [
    '<iframe src="/one" data-doop-prop="art"></iframe>',
    '<img data-doop-prop="art"><img data-doop-prop="src:art">',
    '<img data-doop-prop="src:art,src:other">',
    '<a data-doop-prop="title:url"></a>',
  ])
    expect(read(template).size).toBe(0)
})

it('limits a missing declared slot to its own instance', () => {
  const badge = def({ id: 'badge', rev: 1 })
  const card = def({ id: 'card', rev: 1, slots: [{ name: 'body', suggested: [] }] })
  const label = '<button data-doop-instance="badge" data-doop-id="abc123" data-doop-rev="1">Buy</button>'
  const sibling = '<section data-doop-instance="card" data-doop-id="def456" data-doop-rev="1"><p>Slotted</p></section>'
  expect(simplePropertyTarget(label, [badge, card], 'abc123')).toEqual({})
  expect(simplePropertyTarget(label + sibling, [badge, card], 'abc123')).toEqual({})
  expect(simplePropertyTarget(label + sibling, [badge, card], 'def456')).toBeUndefined()
  expect(simplePropertyTarget(label + label, [badge], 'abc123')).toBeUndefined()
})

it('accepts a matching standalone root key next to a main with slots and rejects a different key', () => {
  const badge = def({ id: 'badge', rev: 1, template: '<button data-doop-part="root">Buy</button>' })
  const label =
    '<button data-doop-instance="badge" data-doop-id="abc123" data-doop-rev="1" data-doop-part="root">Buy</button>'
  const main = '<section data-doop-component="card"><div data-doop-slot="body"></div></section>'
  expect(simplePropertyTarget(main + label, [badge], 'abc123')).toEqual({})
  const renamed = label.replace(
    '>Buy',
    ` data-doop-overrides='{"root":{"attrs":{"data-doop-name":"Custom"}}}' data-doop-name="Custom">Buy`,
  )
  expect(simplePropertyTarget(renamed, [badge], 'abc123')).toEqual({})
  expect(simplePropertyTarget(label.replace('root', 'wrong'), [badge], 'abc123')).toBeUndefined()
  expect(simplePropertyTarget(main.replace('</section>', label + '</section>'), [badge], 'abc123')).toBeUndefined()
})

it('recognizes a current outer instance with attribute overrides independently of field editing', () => {
  const badge = def({ id: 'badge', rev: 1 })
  const edited = `<button data-doop-instance="badge" data-doop-id="abc123" data-doop-rev="1" data-doop-overrides='{"hint":{"attrs":{"title":"mine"}}}'><b data-doop-part="hint" title="mine">Tip</b></button>`
  expect(simplePropertyTarget(edited, [badge], 'abc123')).toBeUndefined()
  expect(isOuterInstance(edited, badge, 'abc123')).toBe(true)
  expect(isOuterInstance(edited + edited, badge, 'abc123')).toBe(false)
  expect(isOuterInstance(edited, { ...badge, rev: 2 }, 'abc123')).toBe(false)
  expect(isOuterInstance('<div data-doop-instance="card">' + edited + '</div>', badge, 'abc123')).toBe(false)
})

it('recognizes static HTML slots only when their owner, name and part match the template', () => {
  const badge = def({ id: 'badge', rev: 1 })
  const slot = '<i data-doop-slot="body" data-doop-part="note"><b>My note</b></i>'
  const template = `<section data-doop-part="root"><b data-doop-part="title" data-doop-prop="label">Title</b>${slot}</section>`
  const card = def({ id: 'card', rev: 1, slots: [{ name: 'body', suggested: [] }], template })
  const label = '<button data-doop-instance="badge" data-doop-id="abc123" data-doop-rev="1">Buy</button>'
  const wrap = (content: string) =>
    `<section data-doop-instance="card" data-doop-id="def456" data-doop-rev="1">${content}</section>`
  const direct = (html: string, owner = card) => simplePropertyTarget(html, [badge, owner], 'def456')
  expect(direct(wrap(slot))).toEqual({})
  const fallback = '<doop-use component="badge" data-doop-part="defaultBadge"></doop-use>'
  const row = { ...card, template: template.replace('<b>My note</b>', fallback) }
  const other = label.replace('abc123', 'ghi789')
  const keyed = label.replace('<button', '<button data-doop-part="defaultBadge"')
  for (const content of [keyed, label]) {
    const html = wrap(slot.replace('<b>My note</b>', content)) + other
    expect(direct(html, row)).toEqual({})
    expect(simplePropertyTarget(html, [badge, row], 'ghi789')).toEqual({})
    const target = simplePropertyTarget(html, [badge, row], 'abc123')
    if (content === keyed) expect(target).toBeUndefined()
    else expect(target?.parent?.slotName).toBe('body')
  }
  expect(direct(wrap(slot.replace('<b>My note</b>', keyed.replace('defaultBadge', 'title'))), row)).toBeUndefined()
  for (const attr of ['id="abc123"', 'data-doop-if="show"', 'data-doop-prop="title"', 'overrides="{}"']) {
    const unsafe = row.template.replace('<doop-use ', `<doop-use ${attr} `)
    expect(direct(wrap(slot.replace('<b>My note</b>', label)), { ...row, template: unsafe })).toBeUndefined()
  }
  const withChildren = wrap(slot.replace('My note', label + label.replace('abc123', 'ghi789')))
  for (const id of ['abc123', 'ghi789']) {
    expect(simplePropertyTarget(withChildren, [badge, card], id)).toEqual({
      parent: { instanceId: 'def456', componentId: card.id, revision: card.rev, part: 'note', slotName: 'body' },
    })
  }
  expect(direct(withChildren)).toEqual({})
  expect(instanceResetTarget(withChildren, [badge, card], 'def456')).toBeUndefined()
  expect(instanceResetTarget(withChildren, [badge, card], 'abc123')).toEqual({
    parent: { instanceId: 'def456', componentId: card.id, revision: card.rev, part: 'note', slotName: 'body' },
    expectedInstance: '{}',
  })
  expect(direct(withChildren.replace('ghi789', 'abc123'))).toBeUndefined()
  expect(simplePropertyTarget(label + wrap(slot), [card, badge], 'abc123')).toEqual({})
  for (const html of [
    wrap(''),
    wrap(slot + slot),
    wrap(slot.replace('note"', 'other"')),
    wrap(slot.replace('body', 'unknown')),
    wrap('') + slot,
    wrap(slot.replace('<b>My note</b>', label.replace('<button', '<button data-doop-part="fake"'))),
    wrap(slot.replace('<b>My note</b>', '<doop-use component="badge"></doop-use>')),
  ])
    expect(direct(html)).toBeUndefined()
  for (const inner of [
    `<div data-doop-if="visible">${slot}</div>`,
    slot.replace('<b>', '<b data-doop-prop="label">'),
  ]) {
    expect(direct(wrap(slot), { ...card, template: template.replace(slot, inner) })).toBeUndefined()
  }
})

it('isolates nested slots from standalone and directly placed edit targets, including after a style edit', () => {
  const badge = def({ id: 'badge', rev: 1, template: '<button data-doop-part="root">Buy</button>' })
  const owner = (id: string, name: string) =>
    def({
      id,
      rev: 1,
      slots: [{ name, suggested: [] }],
      template: `<section data-doop-part="root"><div data-doop-slot="${name}" data-doop-part="part"></div></section>`,
    })
  const defs = [badge, owner('card', 'body'), owner('row', 'accessory')]
  const item = '<button data-doop-instance="badge" data-doop-id="abc123" data-doop-rev="1">Buy</button>'
  const accessory = item
    .replace('abc123', 'xyz789')
    .replace('<button', `<button data-doop-overrides='{"root":{"style":{"opacity":"0.5"}}}'`)
  const nested = `<section data-doop-instance="row" data-doop-id="row123" data-doop-rev="1">
    <div data-doop-slot="accessory" data-doop-part="part">${accessory}</div></section>`
  for (const marker of ['', ` data-doop-overrides='{"root":{"style":{"opacity":"0.8"}}}'`]) {
    const placed = item.replace('<button', '<button' + marker)
    const html =
      `<section data-doop-instance="card" data-doop-id="def456" data-doop-rev="1">
      <div data-doop-slot="body" data-doop-part="part">${nested}${placed}</div></section>` +
      item.replace('abc123', 'ghi789')
    expect(simplePropertyTarget(html, defs, 'ghi789')).toEqual({})
    expect(simplePropertyTarget(html, defs, 'abc123')?.parent?.slotName).toBe('body')
    const body = { componentId: 'card', instanceId: 'def456', revision: 1, part: 'part', slotName: 'body' }
    const through = [{ componentId: 'row', instanceId: 'row123', revision: 1, part: 'part', slotName: 'accessory' }]
    expect(simplePropertyTarget(html, defs, 'xyz789')).toEqual({ parent: { ...body, through } })
    expect(simplePropertyTarget(html, defs, 'row123')).toEqual({ parent: body })
    expect(simplePropertyTarget(html.replace('xyz789', 'abc123'), defs, 'abc123')).toBeUndefined()
  }
})

it('resolves a slot on the instance root without caching a previous definition or selection', () => {
  const badge = def({ id: 'badge', rev: 1 })
  const row = def({
    id: 'row',
    rev: 1,
    slots: [{ name: 'body', suggested: [] }],
    template: '<div data-doop-part="root" data-doop-slot="body"></div>',
  })
  const html =
    '<div data-doop-instance="row" data-doop-slot="body" data-doop-id="abc123" data-doop-rev="1"><span data-doop-instance="badge" data-doop-rev="1" data-doop-id="def456"></span></div>'
  const defs = [row, badge]
  expect(simplePropertyTarget(html, defs, 'def456')).toEqual({
    parent: { componentId: 'row', instanceId: 'abc123', revision: 1, part: 'root', slotName: 'body' },
  })
  expect(
    simplePropertyTarget(html, [{ ...row, template: '<div>' + row.template + '</div>' }, badge], 'def456'),
  ).toBeUndefined()
  expect(simplePropertyTarget(html, [{ ...row, rev: 2 }, badge], 'def456')).toBeUndefined()
  expect(simplePropertyTarget(html.replace('def456', 'ghi789'), defs, 'def456')).toBeUndefined()
})

it('distinguishes inherited properties from local pins when editing or resetting a configured child', () => {
  const badge = def({ id: 'badge' })
  const card = def({
    id: 'card',
    template:
      '<section data-doop-part="root"><doop-use component="badge" data-doop-part="icon" label="Fixed"></doop-use></section>',
  })
  const child = `<button data-doop-instance="badge" data-doop-id="def456" data-doop-rev="1" data-doop-part="icon" data-doop-props='{"label":"Fixed"}'>Fixed</button>`
  const sibling = '<button data-doop-instance="badge" data-doop-id="ghi789" data-doop-rev="1">Buy</button>'
  for (const marker of ['', ` data-doop-overrides='{"root":{"style":{"opacity":"0.8"}}}'`]) {
    const html = `<section data-doop-instance="card" data-doop-id="abc123" data-doop-rev="1"${marker}>${child}</section>${sibling}`
    expect(simplePropertyTarget(html, [card, badge], 'abc123')).toEqual({})
    expect(simplePropertyTarget(html, [card, badge], 'ghi789')).toEqual({})
    const defs = [card, badge]
    const parent = { instanceId: 'abc123', componentId: 'card', revision: 1, part: 'icon' }
    expect(simplePropertyTarget(html, defs, 'def456')).toEqual({
      parent,
      configured: { defaults: { label: 'Fixed' }, inherited: ['label'] },
    })
    expect(instanceResetTarget(html, defs, 'def456')).toEqual({ parent, expectedInstance: '{}' })
    expect(instanceResetTarget(html, defs, 'abc123')?.expectedInstance).toBe(
      marker ? '{"parts":{"root":{"style":{"opacity":"0.8"}}}}' : '{}',
    )
    const stale = html.replace('<button', `<button data-doop-inherited='["label"]'`).replace('Fixed', 'Old')
    expect(simplePropertyTarget(stale, defs, 'def456')).toBeUndefined()
    const pinned = html.replace('<button', '<button data-doop-inherited="[]"')
    expect(instanceResetTarget(pinned, defs, 'def456')).toEqual({
      parent,
      expectedInstance: '{"props":{"label":"Fixed"}}',
    })
    expect(instanceResetTarget(pinned, defs, 'abc123')?.expectedInstance).toContain(
      '"icon":{"inheritProps":true,"use":{"props":{"label":"Fixed"}}}',
    )
    expect(instanceResetTarget(html, [card, badge], 'ghi789')).toEqual({ expectedInstance: '{}' })
  }
  const other = def({ id: 'other' })
  const swapped = `<section data-doop-instance="card" data-doop-id="abc123" data-doop-rev="1" data-doop-overrides='{"icon":{"swap":"other"}}'>${child.replace('"badge"', '"other"')}</section>`
  expect(simplePropertyTarget(swapped, [card, badge, other], 'abc123')).toBeUndefined()
})

it('guards the parent and each distinct keyed child', () => {
  const badge = def({ id: 'badge', rev: 1 })
  const other = def({ id: 'other', rev: 1 })
  const use = '<doop-use data-doop-part="icon" component="badge"></doop-use>'
  const card = def({ id: 'card', rev: 1, template: `<section>${use}</section>` })
  const child =
    '<span data-doop-instance="badge" data-doop-part="icon" data-doop-id="def456" data-doop-rev="1">Buy</span>'
  const parent = (body: string) =>
    `<section data-doop-instance="card" data-doop-id="abc123" data-doop-rev="1">${body}</section>`
  const direct = (body: string, target = 'abc123', owner = card) =>
    simplePropertyTarget(parent(body), [owner, badge, other], target)
  expect(direct(child)).toEqual({})
  const target = { parent: { instanceId: 'abc123', componentId: card.id, revision: 1, part: 'icon' } }
  expect(direct(child, 'def456')).toEqual(target)
  const pinned = child.replace('<span', `<span data-doop-props='{"label":""}'`)
  expect(direct(pinned, 'def456')).toEqual(target)
  expect(direct(pinned)).toEqual({})
  const replacement = child.replace('"badge"', '"other"')
  const marker = '{"icon":{"swap":"other"}}'
  const swapped = (body: string, raw = marker, id = 'def456') =>
    simplePropertyTarget(
      parent(body).replace('<section', `<section data-doop-overrides='${raw}'`),
      [card, badge, other],
      id,
    )
  expect(swapped(replacement)).toEqual(target)
  expect(swapped(replacement, marker, 'abc123')).toEqual({})
  expect(swapped(child)).toBeUndefined()
  expect(swapped('', marker, 'abc123')).toBeUndefined()
  expect(swapped(child.replace('def456', 'ghi789') + replacement)).toBeUndefined()
  for (const raw of [
    '{',
    '{}',
    '{"icon":{"swap":"missing"}}',
    '{"icon":{"swap":"other","hidden":true}}',
    '{"another":{"swap":"other"}}',
  ])
    expect(swapped(replacement, raw)).toBeUndefined()
  for (const template of [
    `<section>${use.replace('component=', 'label="fixed" component=')}</section>`,
    `<section><i data-doop-if="active">${use}</i></section>`,
    `<section><span data-doop-part="icon"></span>${use}</section>`,
    `<section data-doop-prop="label">${use}</section>`,
  ])
    expect(direct(child, 'def456', { ...card, template })).toBeUndefined()
  expect(direct(child, 'absent')).toBeUndefined()
  const malformed = child.replace('<span', '<span data-doop-overrides="{}"')
  expect(direct(malformed)).toEqual({})
  expect(direct(malformed, 'def456')).toBeUndefined()
  for (const body of [
    child.replace('"badge"', '"other"'),
    child.replace('"icon"', '"unknown"'),
    child.replace('data-doop-part="icon"', ''),
    child.replace('data-doop-rev="1"', 'data-doop-rev="2"'),
    child.replace('<span', '<span data-doop-props="{}"'),
    child + child.replace('def456', 'ghi789'),
    child.replace('def456', 'abc123'),
  ])
    expect(direct(body)).toBeUndefined()
  for (const nested of [
    use + use,
    use.replace('<doop-use', '<doop-use overrides="{}"'),
    use.replace('</doop-use>', 'Filled</doop-use>'),
  ])
    expect(direct(child, 'abc123', { ...card, template: `<section>${nested}</section>` })).toBeUndefined()
})

it('traces every intermediate owner in order and refuses stale or hidden positions', () => {
  const leaf = def({ id: 'badge' })
  const replacement = def({ id: 'seal' })
  const owner = (id: string, child: string) =>
    def({
      id,
      template: `<div><doop-use component="${child}" data-doop-part="${child}"></doop-use></div>`,
    })
  const shelf = owner('shelf', 'card')
  const card = owner('card', 'item')
  const item = owner('item', 'badge')
  const html = `<div data-doop-instance="shelf" data-doop-id="abc123" data-doop-rev="1">
    <div data-doop-instance="card" data-doop-id="def456" data-doop-part="card" data-doop-rev="1">
      <div data-doop-instance="item" data-doop-id="ghi789" data-doop-part="item" data-doop-rev="1" data-doop-overrides='{"badge":{"swap":"seal"}}'>
        <button data-doop-instance="seal" data-doop-id="jkl012" data-doop-part="badge" data-doop-rev="1" data-doop-props='{"label":"Hi"}'>Hi</button>
      </div>
    </div>
  </div>`
  const read = (markup: string, middle = card) =>
    simplePropertyTarget(markup, [shelf, middle, item, leaf, replacement], 'jkl012')
  expect(read(html)).toEqual({
    parent: {
      instanceId: 'abc123',
      componentId: 'shelf',
      revision: 1,
      part: 'card',
      through: [
        { instanceId: 'def456', componentId: 'card', revision: 1, part: 'item' },
        { instanceId: 'ghi789', componentId: 'item', revision: 1, part: 'badge' },
      ],
    },
  })
  const reset = (id: string, markup = html) => instanceResetTarget(markup, [shelf, card, item, leaf, replacement], id)
  expect(reset('jkl012')).toEqual({ ...read(html), expectedInstance: '{"props":{"label":"Hi"}}' })
  expect(reset('ghi789')?.expectedInstance).toBe('{"parts":{"badge":{"swap":"seal","use":{"props":{"label":"Hi"}}}}}')
  expect(reset('ghi789', html.replace(` data-doop-props='{"label":"Hi"}'`, ''))?.expectedInstance).toBe(
    '{"parts":{"badge":{"swap":"seal","use":{}}}}',
  )
  expect(reset('def456')?.expectedInstance).toBe(
    '{"parts":{"item":{"use":{"parts":{"badge":{"swap":"seal","use":{"props":{"label":"Hi"}}}}}}}}',
  )
  expect(read(html, { ...card, rev: 2 })).toBeUndefined()
  expect(
    read(html, { ...card, template: card.template.replace('<div>', '<div data-doop-if="visible">') }),
  ).toBeUndefined()
  expect(read(html.replace('def456', 'ghi789'))).toBeUndefined()
  expect(read(html.replace('"swap":"seal"', '"swap":"badge"'))).toBeUndefined()
  expect(read(html.replace('data-doop-part="item"', 'data-doop-part="unknown"'))).toBeUndefined()
})

it('keeps custom text and style alongside a guarded property only on independent parts', () => {
  const badge = def({
    template:
      '<button data-doop-part="root"><span data-doop-part="title" data-doop-prop="label">Buy</span><small data-doop-part="note" style="color: red">More   info</small></button>',
  })
  const read = (marker: string) =>
    simplePropertyTarget(
      `<button data-doop-instance="${badge.id}" data-doop-id="abc123" data-doop-rev="1" data-doop-overrides='${marker}'><span data-doop-part="title">Buy</span><small data-doop-part="note">Local</small></button>`,
      [badge],
      'abc123',
    )
  expect(read('{"note":{"style":{"color":null},"text":"Local"},"title":{"style":{"color":"red"}}}')).toEqual({})
  for (const raw of [
    '{"note":{"style":{"color":"red"}}}',
    '{"note":{"text":"More info"}}',
    '{"note":{"style":{"font-weight":null}}}',
    '{"title":{"text":"Masked"}}',
    '{"root":{"text":"Erased"}}',
    '{"note":{"text":"Local","text":"Other"}}',
    '{"unknown":{"style":{"color":"red"}}}',
    '{"note":{"style":{"color":"blue"},"hidden":true}}',
  ])
    expect(read(raw)).toBeUndefined()
})
it('lets the active field blur before a local style reset', () => {
  act(() => root.render(<ResetPropertyButton name="min-width" disabled={false} onReset={vi.fn()} />))
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  button('Reset min-width')!.dispatchEvent(down)
  expect(down.defaultPrevented).toBe(false)
})

it('offers local text on a linked part and keeps its saved overrides', () => {
  mocks.writer = 'server'
  const current = def({
    template: '<button data-doop-part="r"><span data-doop-part="l">Buy</span></button>',
    props: [],
  })
  const view = {
    ...frame,
    html: frame.html
      .replace(' data-doop-part="r"', ` data-doop-overrides='{"l":{"text":"Custom"}}'`)
      .replace('Buy', 'Custom'),
  }
  mocks.components = [current]
  mocks.frames = [view]
  const context = componentContextOf(view.html, 'span', [current])
  act(() => root.render(<ComponentSection frame={view} context={context} />))
  expect(container.querySelector<HTMLInputElement>('input[aria-label="Element text"]')?.value).toBe('Custom')
  for (const label of ['Reset Element text', 'Go to main', 'Detach']) {
    const action = button(label)!
    expect(action.title).toBe(label)
    expect(action.querySelector('svg')).not.toBeNull()
    expect(action.textContent).toBe('')
  }
  const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true })
  button('Reset Element text')!.dispatchEvent(down)
  expect(down.defaultPrevented).toBe(true)
  expect(context).toMatchObject({ kind: 'instance', part: 'l' })
  expect(view.html).toContain('>Custom</span>')
  expect(mocks.editProperty).not.toHaveBeenCalled()
  expect(mocks.changeInstances).not.toHaveBeenCalled()
})

it('retains the slot gesture and empty draft when a collaborator inserts rich children', async () => {
  mocks.writer = 'server'
  const session = editorSession()
  const template = '<button data-doop-part="r"><span data-doop-part="l" data-doop-slot="message">Hello</span></button>'
  const current = def({ template, props: [], slots: [{ name: 'message', suggested: [] }] })
  const draw = (content: string) => {
    const view = {
      ...frame,
      html: frame.html
        .replace(' data-doop-part="r"', '')
        .replace('data-doop-part="l">Buy', 'data-doop-part="l" data-doop-slot="message">' + content),
    }
    mocks.components = [current]
    mocks.frames = [view]
    act(() => root.render(<ComponentSection frame={view} context={componentContextOf(view.html, 'span', [current])} />))
  }
  const field = () => container.querySelector<HTMLInputElement>('input[aria-label="Slot text"]')!
  for (const content of ['<b>New</b>', '<!--empty-->', 'multiple\nlines']) {
    draw(content)
    expect(field()).toBeNull()
  }
  draw(' My text ')
  const input = field()
  expect(input.value).toBe(' My text ')
  act(() => input.focus())
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, '')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  draw('<b>Their message</b>')
  expect(input.isConnected).toBe(true)
  mocks.editProperty.mockRejectedValueOnce(new ApiError(409, 'conflict'))
  await act(async () => {
    input.blur()
    await Promise.all(session.saves)
  })
  expect(mocks.editProperty).toHaveBeenCalledWith(
    expect.objectContaining({
      type: 'set-component-slot-text',
      part: 'l',
      slotName: 'message',
      expectedText: ' My text ',
      next: '',
    }),
  )
  expect(field().readOnly).toBe(true)
  expect(field().value).toBe('')
  expect(mocks.changeInstances).not.toHaveBeenCalled()
  act(() => button('Discard draft')!.click())
  expect(field()).toBeNull()
})
