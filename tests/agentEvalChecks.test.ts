import { describe, expect, it } from 'vitest'
import type { CanvasState, ComponentState, Instance } from '../scripts/agent-eval/canvas.ts'
import type { Look } from '../scripts/agent-eval/look.ts'
import { TASKS } from '../scripts/agent-eval/tasks.ts'

/* The agent test set's checks that count copies (scripts/agent-eval/tasks.ts), on canvases written by hand, no agent
   involved. A check that misreads a right answer would show as a model doing worse than the baseline. The restyle
   check renders the screen: agentEvalChecks.browser.test.ts. */

const task = (id: string) => TASKS.find((t) => t.id === id)!
const noLook: Look = () => Promise.reject(new Error('these checks read no rendered screen'))

const component = (id: string, name: string): ComponentState => ({ id, name, rev: 1, mainFrameId: null, source: '' })

/** A canvas of `components` whose one screen, added by the run, is `composed` written out, with `instances` the copies
 *  placed on it directly (its short form only has to differ from nothing before). */
function added(components: ComponentState[], composed: string, instances: Instance[] = []): CanvasState {
  return {
    frames: [
      {
        id: 'new',
        name: components.some((entry) => entry.name === 'Tag') ? 'Tags' : 'Actions',
        html: '<body></body>',
        composed,
        instances,
        box: '{}',
      },
    ],
    components,
  }
}

/** A copy of the component `id` written out as the composed form does: the component's id on its root. */
const copy = (id: string, n: number, inner: string, tag = 'div') =>
  `<${tag} data-doop-instance="${id}" data-doop-id="${id}${n}">${inner}</${tag}>`

const ACTIONS = 'New Open Save Share Export Print Copy Paste Undo Redo Delete Archive'.split(' ')

describe('the many-buttons check', () => {
  const button = component('cbtn', 'Button')
  const before: CanvasState = { frames: [], components: [button] }
  const grid: Look = async () =>
    ACTIONS.map((_, n) => ({
      id: `cbtn${n}`,
      x: (n % 4) * 120,
      y: Math.floor(n / 4) * 48,
      width: 100,
      height: 32,
      paint: 'button',
      red: false,
    }))
  const check = (after: CanvasState) => task('many-buttons').check(before, after, grid)

  it('counts Buttons placed on the screen', async () => {
    const placed = ACTIONS.map((_, n) => ({
      instance_id: `cbtn${n}`,
      component: 'Button',
      component_id: 'cbtn',
      props: {},
      overridden_parts: [],
    }))
    const after = added([button], ACTIONS.map((label, n) => copy('cbtn', n, label, 'button')).join(''), placed)
    expect(await check(after)).toBeUndefined()
  })

  it('counts Buttons inside the slots of another component the agent made', async () => {
    const tile = component('ctile', 'ActionTile')
    const after = added(
      [button, tile],
      ACTIONS.map((label, n) => copy('ctile', n, copy('cbtn', n, label, 'button'))).join(''),
    )
    expect(await check(after)).toBeUndefined()
  })

  it('does not count buttons that are not Button copies', async () => {
    const after = added([button], ACTIONS.map((label) => `<button class="btn">${label}</button>`).join(''))
    expect(await check(after)).toBe('0 Button copies (references) on the new screen, 12 asked for')
  })
})

describe('the component-40 check', () => {
  const words =
    'Design Research Product Brand Motion Writing Strategy Growth Data Ops Mobile Web Desktop Audio Video Print Retail Health Finance Travel Food Music Sports Games Science Education Legal Energy Climate Space Robots Cities Housing Fashion Beauty Pets Books Film Theatre Comics'.split(
      ' ',
    )
  const tag = component('ctag', 'Tag')
  const before: CanvasState = { frames: [], components: [] }
  const check = (after: CanvasState) => task('component-40').check(before, after, noLook)

  it('counts Tags inside another component the agent made', async () => {
    const list = component('clist', 'TagList')
    const after = added([tag, list], copy('clist', 0, words.map((word, n) => copy('ctag', n, word, 'span')).join('')))
    expect(await check(after)).toBeUndefined()
  })

  it('requires the requested screen name', async () => {
    const after = added([tag], words.map((word, n) => copy('ctag', n, word)).join(''))
    after.frames[0]!.name = 'New'
    expect(await check(after)).toBeTruthy()
  })

  it('does not count tags drawn without the component', async () => {
    const after = added([tag], words.map((word) => `<svg><text>${word}</text></svg>`).join(''))
    expect(await check(after)).toBe('0 Tag copies (references) on the new screen, 40 asked for')
  })
})

it('rejects an otherwise correct button rename that also resizes the screen', async () => {
  function home(label: string, width: number): CanvasState {
    return {
      frames: [
        {
          id: 'home',
          name: 'Home',
          html: `<doop-use component="Button" id="cbtn1" label="${label}"></doop-use>`,
          composed: copy('cbtn', 1, label, 'button'),
          box: JSON.stringify({ width }),
          instances: [
            { instance_id: 'cbtn1', component: 'Button', component_id: 'cbtn', props: { label }, overridden_parts: [] },
          ],
        },
      ],
      components: [component('cbtn', 'Button')],
    }
  }
  const check = (width: number) => task('label').check(home('Book a demo', 1280), home('Talk to sales', width), noLook)
  expect(await check(1280)).toBeUndefined()
  expect(await check(1)).toBeTruthy()
})

describe('deleting Icon', () => {
  const icon = component('icon', 'Icon')
  const card = component('card', 'Card')
  const before = added([icon, card], '<h1>Home</h1><svg class="icon"></svg><p>Card text</p>')
  before.frames[0]!.html = '<h1>Home</h1><doop-use component="Icon"></doop-use><p>Card text</p>'
  const after = () => {
    const deleted = structuredClone(before)
    deleted.components.shift()
    // A deleted copy is written out in the short form too.
    deleted.frames[0]!.html = deleted.frames[0]!.composed
    return deleted
  }
  const check = (state: CanvasState) => task('delete-component').check(before, state, noLook)

  it('allows the short form to expand while keeping the same rendered document', async () => {
    expect(await check(after())).toBeUndefined()
  })
  it('rejects changed screen content and changed component definitions', async () => {
    const edited = after()
    edited.frames[0]!.composed = edited.frames[0]!.composed.replace('<h1>Home</h1>', '')
    expect(await check(edited)).toBeTruthy()
    const changed = after()
    changed.components[0]!.source = 'Different card'
    expect(await check(changed)).toBeTruthy()
    const moved = after()
    moved.frames[0]!.box = '{"width":1}'
    expect(await check(moved)).toBeTruthy()
  })
})
