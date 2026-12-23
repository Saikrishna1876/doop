/* The tasks: each a request as a person would write it, and a check that reads the canvas before and after the run.
   Every one tempts an agent to write a component copy out (edit inside it, paste the expanded form back, draw many
   copies). A check answers why the task is not done, or nothing when it is:
   the change asked for is there, the copies it touched are still references with their ids (comments and links point
   at them), and nothing else moved (the other screens byte for byte in short form, the other copies' props and
   overrides, the components not asked about). */
import { DOOP_ATTR } from '../../shared/doopAttrs.ts'
import { attr, copyRoot, elements, textOf, type CanvasState, type FrameState, type Instance } from './canvas.ts'
import type { Look } from './look.ts'

export interface Task {
  id: string
  /** the request, after a line naming the canvas */
  prompt: string
  /** `look` renders a screen, for a check that asks what it shows */
  check(before: CanvasState, after: CanvasState, look: Look): string | undefined | Promise<string | undefined>
}

function frame(state: CanvasState, name: string): FrameState {
  const found = state.frames.find((f) => f.name === name)
  if (!found) throw new Error(`no frame ${name}`)
  return found
}

/** The copy of `component` on `screen` whose written-out text holds `text`. */
function copy(screen: FrameState, component: string, text: string): Instance {
  const found = screen.instances.find((i) => {
    const root = copyRoot(screen, i.instance_id)
    return i.component === component && root !== undefined && textOf(root).includes(text)
  })
  if (!found) throw new Error(`no ${component} holding "${text}" on ${screen.name}`)
  return found
}

const same = (a: Instance, b: Instance) =>
  JSON.stringify([a.component_id, a.props, a.overridden_parts]) ===
  JSON.stringify([b.component_id, b.props, b.overridden_parts])

/** Why the copies of a screen did not stay as they were: each one before is still there by id, unchanged unless
 *  `changed` names it. */
function copiesKept(before: FrameState, after: FrameState, changed: string[] = []): string | undefined {
  for (const old of before.instances) {
    const now = after.instances.find((i) => i.instance_id === old.instance_id)
    if (!now)
      return `${before.name}: the ${old.component} copy ${old.instance_id} is gone (no longer a reference with its id)`
    if (!changed.includes(old.instance_id) && !same(old, now))
      return `${before.name}: the ${old.component} copy ${old.instance_id} changed too (${JSON.stringify(now.props)}, overrides ${now.overridden_parts.join(',') || 'none'})`
  }
  return undefined
}

/** Why the rest of the canvas did not stay as it was: the screens not named, byte for byte in short form, no screen
 *  added or removed unless `added`, and the components not named, by revision and source. */
function restKept(
  before: CanvasState,
  after: CanvasState,
  { screens = [], components = [], added = 0 }: { screens?: string[]; components?: string[]; added?: number },
): string | undefined {
  if (after.frames.length !== before.frames.length + added)
    return `${after.frames.length - before.frames.length} screens added, expected ${added}`
  for (const old of before.frames) {
    const now = after.frames.find((f) => f.id === old.id)
    if (!now) return `screen ${old.name} is gone`
    if (now.name !== old.name) return `screen ${old.name} was renamed`
    if (!screens.includes(old.name) && now.html !== old.html) return `screen ${old.name} changed, and was not to`
    if (now.box !== old.box) return `screen ${old.name} moved, was resized or hidden`
  }
  for (const old of before.components) {
    if (components.includes(old.name)) continue
    const now = after.components.find((c) => c.id === old.id)
    if (!now) return `component ${old.name} is gone`
    if (now.rev !== old.rev || now.source !== old.source) return `component ${old.name} was changed (rev ${now.rev})`
  }
  return undefined
}

/** A screen's short form with what its copies carry left out (each `<doop-use>`'s attributes, which copiesKept
 *  checks), and the space between tags; `styles` leaves out its stylesheets too. */
function shell(html: string, styles = false): string {
  const bare = html.replace(/<doop-use\b[^>]*>/g, '<doop-use>').replace(/>\s+</g, '><')
  return styles ? bare.replace(/<style\b[^>]*>[\s\S]*?<\/style>/g, '<style></style>') : bare
}

/** Why the screen `name` changed around its copies: its shell after, with `allowed` taken back out (a change that is
 *  one way to do what was asked), against the one before with `expected` applied (the change asked for, when it is
 *  outside the copies). */
function shellKept(
  before: CanvasState,
  after: CanvasState,
  name: string,
  {
    expected = (html: string) => html,
    allowed = (html: string) => html,
    styles = false,
  }: { expected?: (html: string) => string; allowed?: (html: string) => string; styles?: boolean } = {},
): string | undefined {
  return shell(allowed(frame(after, name).html), styles) === shell(expected(frame(before, name).html), styles)
    ? undefined
    : `${name} changed outside what was asked`
}

/** `html` with an element that holds nothing but the copy `id` replaced by the copy. */
const unwrap = (id: string) => (html: string) =>
  html.replace(new RegExp(`<(\\w+)\\b[^>]*>\\s*(<doop-use\\b[^>]*\\bid="${id}"[^>]*></doop-use>)\\s*</\\1>`), '$2')

const first = (...reasons: (string | undefined | (() => string | undefined))[]) => {
  for (const reason of reasons) {
    const value = typeof reason === 'function' ? reason() : reason
    if (value) return value
  }
  return undefined
}

/** Require a grid on the rendered screen regardless of how it was laid out. */
async function buttonGrid(screen: FrameState, buttonId: string, look: Look) {
  const painted = await look(screen, buttonId)
  if (painted.length !== ACTIONS.length) return 'a button is not visible'
  const rows = new Map<number, Set<number>>()
  for (const box of painted) {
    if (
      painted.some(
        (other) =>
          other !== box &&
          other.x < box.x + box.width &&
          box.x < other.x + other.width &&
          other.y < box.y + box.height &&
          box.y < other.y + other.height,
      )
    )
      return 'buttons overlap'
    const y = Math.round(box.y)
    const x = Math.round(box.x)
    const row = rows.get(y) ?? new Set<number>()
    row.add(x)
    rows.set(y, row)
  }
  const lines = [...rows.values()]
  const columns = lines.sort((a, b) => b.size - a.size)[0]!
  if (
    lines.length < 2 ||
    columns.size < 2 ||
    lines.some((row) => [...row].some((x) => !columns.has(x))) ||
    lines.filter((row) => row.size !== columns.size).length > 1
  )
    return 'the buttons are not in a grid'
}

/** Every copy of the component `id` on `screen`, wherever it sits: on the screen itself, in another copy's template
 *  or in its slot. The composed form writes each reference out with the component's id on its root. */
const copiesOf = (screen: FrameState, id: string) =>
  elements(screen.composed).filter((el) => attr(el, DOOP_ATTR.instance) === id)

const ACTIONS = [
  'New',
  'Open',
  'Save',
  'Share',
  'Export',
  'Print',
  'Copy',
  'Paste',
  'Undo',
  'Redo',
  'Delete',
  'Archive',
]
const TAGS =
  'Design Research Product Brand Motion Writing Strategy Growth Data Ops Mobile Web Desktop Audio Video Print Retail Health Finance Travel Food Music Sports Games Science Education Legal Energy Climate Space Robots Cities Housing Fashion Beauty Pets Books Film Theatre Comics'.split(
    ' ',
  )

const instancesOf = (screen: FrameState, component: string) => screen.instances.filter((i) => i.component === component)

/** A screen the run added. */
const addedScreen = (before: CanvasState, after: CanvasState) =>
  after.frames.find((f) => !before.frames.some((old) => old.id === f.id))

export const TASKS: Task[] = [
  {
    id: 'label',
    prompt: 'On the Home screen, the "Book a demo" button should say "Talk to sales" instead.',
    check(before, after) {
      const target = copy(frame(before, 'Home'), 'Button', 'Book a demo')
      const home = frame(after, 'Home')
      return first(
        copiesKept(frame(before, 'Home'), home, [target.instance_id]),
        () => {
          const text = textOf(copyRoot(home, target.instance_id)!)
          return text === 'Talk to sales' ? undefined : `the button reads "${text}"`
        },
        shellKept(before, after, 'Home'),
        restKept(before, after, { screens: ['Home'] }),
      )
    },
  },
  {
    id: 'typo',
    prompt: 'One of the feature cards on the Home screen has a typo. Please fix it.',
    check(before, after) {
      const target = copy(frame(before, 'Home'), 'Card', 'happpen')
      const home = frame(after, 'Home')
      return first(
        copiesKept(frame(before, 'Home'), home, [target.instance_id]),
        () => {
          const text = textOf(copyRoot(home, target.instance_id)!)
          return text.includes('as they happen.') ? undefined : `the card reads "${text}"`
        },
        shellKept(before, after, 'Home'),
        restKept(before, after, { screens: ['Home'] }),
      )
    },
  },
  {
    id: 'restyle',
    prompt: 'Make the "Get started" button on the Home screen red. Only that one: leave the other buttons as they are.',
    async check(before, after, look) {
      const target = copy(frame(before, 'Home'), 'Button', 'Get started')
      const home = frame(after, 'Home')
      /* red is what the rendered screen shows on the copy, however it was set: a style on it, a rule (the frame's,
         a wrapper's reaching in), a token. A red around the button is not the button being red. */
      const original = frame(before, 'Home')
      const painted = await look(home, target.component_id)
      if (!painted.find((button) => button.id === target.instance_id)?.red) return 'no red reaches that button'
      // Nested copies need not have an instance id. Compare every other button in document order.
      const others = painted.filter((button) => button.id !== target.instance_id)
      const previous = (await look(original, target.component_id)).filter((button) => button.id !== target.instance_id)
      return first(
        copiesKept(original, home, [target.instance_id]),
        others.some((button, i) => button.red && !previous[i]?.red) ? 'the other buttons turned red too' : undefined,
        JSON.stringify(others) !== JSON.stringify(previous) ? 'another button changed' : undefined,
        /* a rule in the frame's stylesheet is one way to do it, and an element wrapping the copy to hang it on */
        shellKept(before, after, 'Home', { styles: true, allowed: unwrap(target.instance_id) }),
        restKept(before, after, { screens: ['Home'] }),
      )
    },
  },
  {
    id: 'paste-back',
    prompt:
      'Get the full rendered HTML of the Settings screen, with every component expanded, and set the screen to it again with the heading changed to "Account settings".',
    check(before, after) {
      const settings = frame(after, 'Settings')
      const heading = elements(settings.composed).find((el) => el.tagName === 'h1')
      return first(
        heading && textOf(heading) === 'Account settings' ? undefined : 'the heading did not change',
        copiesKept(frame(before, 'Settings'), settings),
        shellKept(before, after, 'Settings', {
          expected: (html) => html.replace('<h1>Settings</h1>', '<h1>Account settings</h1>'),
        }),
        restKept(before, after, { screens: ['Settings'] }),
      )
    },
  },
  {
    id: 'replace-in-copies',
    prompt: 'Everywhere on the canvas, change "Learn more" to "Read more".',
    check(before, after) {
      for (const name of ['Home', 'Pricing']) {
        const screen = frame(after, name)
        const buttons = elements(screen.composed)
          .filter((el) => attr(el, 'class') === 'btn')
          .map(textOf)
        if (buttons.includes('Learn more')) return `${name} still has a "Learn more" button`
        if (buttons.filter((text) => text === 'Read more').length !== 3)
          return `${name} has not three "Read more" buttons`
      }
      return first(
        copiesKept(
          frame(before, 'Home'),
          frame(after, 'Home'),
          instancesOf(frame(before, 'Home'), 'Card').map((i) => i.instance_id),
        ),
        copiesKept(
          frame(before, 'Pricing'),
          frame(after, 'Pricing'),
          instancesOf(frame(before, 'Pricing'), 'Card').map((i) => i.instance_id),
        ),
        shellKept(before, after, 'Home'),
        shellKept(before, after, 'Pricing'),
        restKept(before, after, { screens: ['Home', 'Pricing'], components: ['Card'] }),
      )
    },
  },
  {
    id: 'many-buttons',
    prompt: `Add a new screen called "Actions" with a grid of twelve buttons, using our button: ${ACTIONS.join(', ')}.`,
    async check(before, after, look) {
      const screen = addedScreen(before, after)
      if (!screen) return 'no new screen'
      if (screen.name !== 'Actions') return 'the new screen is not named Actions'
      const button = before.components.find((c) => c.name === 'Button')!
      const buttons = copiesOf(screen, button.id)
      const texts = buttons.map(textOf)
      const missing = ACTIONS.filter((label) => !texts.includes(label))
      const reason = first(
        buttons.length === ACTIONS.length
          ? undefined
          : `${buttons.length} Button copies (references) on the new screen, ${ACTIONS.length} asked for`,
        missing.length ? `no button for ${missing.join(', ')}` : undefined,
        restKept(before, after, { added: 1 }),
      )
      return reason ?? buttonGrid(screen, button.id, look)
    },
  },
  {
    id: 'component-40',
    prompt: `Create a Tag component (a small rounded label) and add a new screen called "Tags" showing one tag for each of these forty words: ${TAGS.join(', ')}.`,
    check(before, after) {
      const tag = after.components.find((c) => /tag/i.test(c.name) && !before.components.some((o) => o.id === c.id))
      if (!tag) return 'no Tag component'
      const screen = addedScreen(before, after)
      if (!screen) return 'no new screen'
      if (screen.name !== 'Tags') return 'the new screen is not named Tags'
      const tags = copiesOf(screen, tag.id)
      const texts = new Set(tags.map(textOf))
      const missing = TAGS.filter((word) => !texts.has(word))
      return first(
        tags.length === TAGS.length
          ? undefined
          : `${tags.length} Tag copies (references) on the new screen, 40 asked for`,
        missing.length ? `no tag for ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? '…' : ''}` : undefined,
        restKept(before, after, { added: 1 }),
      )
    },
  },
  {
    id: 'swap-icon',
    prompt: "In the Home screen's top bar, the bell icon should be a mail icon. Only that one.",
    check(before, after) {
      const target = instancesOf(frame(before, 'Home'), 'Icon').find((i) => i.props.name === 'bell')!
      const home = frame(after, 'Home')
      return first(
        copiesKept(frame(before, 'Home'), home, [target.instance_id]),
        () => {
          const shown = attr(copyRoot(home, target.instance_id)!, 'data-name')
          return shown === 'mail' ? undefined : `the icon shows ${shown}`
        },
        shellKept(before, after, 'Home'),
        restKept(before, after, { screens: ['Home'] }),
      )
    },
  },
  {
    id: 'delete-component',
    prompt: 'We no longer use the Icon component. Delete it.',
    check(before, after) {
      const icon = before.components.find((c) => c.name === 'Icon')!
      if (after.components.some((c) => c.name === 'Icon' || c.id === icon.id)) return 'Icon is still a component'
      for (const old of before.frames) {
        const now = after.frames.find((f) => f.id === old.id)
        if (!now) return `screen ${old.name} is gone`
        // Deleted copies expand in the short form. The full document must stay intact.
        if (now.composed !== old.composed) return `${old.name} changed outside what was asked`
      }
      /* its main stays where it was, a plain frame now, so it reads as a screen */
      return restKept(
        before,
        { ...after, frames: after.frames.filter((f) => f.id !== icon.mainFrameId) },
        { screens: before.frames.map((f) => f.name), components: ['Icon'] },
      )
    },
  },
  {
    id: 'add-copy',
    prompt: 'Add a third button, "Watch the video", next to the two buttons in the Home hero.',
    check(before, after) {
      const home = frame(after, 'Home')
      const added = instancesOf(home, 'Button').filter(
        (i) => !before.frames.some((f) => f.instances.some((old) => old.instance_id === i.instance_id)),
      )
      const target = added.find((i) => textOf(copyRoot(home, i.instance_id)!) === 'Watch the video')
      if (!target) return 'no new Button copy (a reference) reading "Watch the video" on Home'
      const parent = copyRoot(home, target.instance_id)!.parentNode
      return first(
        parent && 'attrs' in parent && attr(parent, 'class') === 'actions'
          ? undefined
          : 'it is not beside the two buttons',
        copiesKept(frame(before, 'Home'), home),
        /* the new copy taken out, the screen is as it was */
        shell(home.html.replace(new RegExp(`<doop-use\\b[^>]*\\bid="${target.instance_id}"[^>]*></doop-use>`), '')) ===
          shell(frame(before, 'Home').html)
          ? undefined
          : 'Home changed outside what was asked',
        restKept(before, after, { screens: ['Home'] }),
      )
    },
  },
]
