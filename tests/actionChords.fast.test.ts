import { describe, expect, it } from 'vitest'
import { chordHint, firstChord, matchesChord } from '../src/lib/actions/chords'
import { isSelectAllShortcut, pressedKey } from '../src/lib/keys'

const key = (k: string, mods: Partial<KeyboardEvent> = {}, code = '') =>
  ({ key: k, code, metaKey: false, ctrlKey: false, altKey: false, shiftKey: false, ...mods }) as KeyboardEvent

describe('matchesChord', () => {
  it('reads mod as ⌘ on a Mac and Ctrl elsewhere', () => {
    expect(matchesChord(key('k', { metaKey: true }), { key: 'k', mod: true }, true)).toBe(true)
    expect(matchesChord(key('k', { ctrlKey: true }), { key: 'k', mod: true }, true)).toBe(false)
    expect(matchesChord(key('k', { ctrlKey: true }), { key: 'k', mod: true }, false)).toBe(true)
  })

  it('takes the Meta key as mod off a Mac too, and nothing for a bare chord', () => {
    expect(matchesChord(key('z', { metaKey: true }), { key: 'z', mod: true }, false)).toBe(true)
    expect(matchesChord(key('n', { metaKey: true }), { key: 'n' }, false)).toBe(false)
  })

  it('wants the modifiers exactly', () => {
    expect(matchesChord(key('g', { metaKey: true, shiftKey: true }), { key: 'g', mod: true }, true)).toBe(false)
    expect(matchesChord(key('G', { metaKey: true, shiftKey: true }), { key: 'g', mod: true, shift: true }, true)).toBe(
      true,
    )
  })

  it('names ⌥ chords by the physical key, since macOS types another character', () => {
    const optionA = key('å', { altKey: true }, 'KeyA')
    expect(matchesChord(optionA, { code: 'KeyA', alt: true }, true)).toBe(true)
  })

  it('reads a non-Latin layout by the physical key, and a Latin one as typed', () => {
    /* Russian: the C key types с, the R key К with ⇧ */
    expect(matchesChord(key('с', { metaKey: true }, 'KeyC'), { key: 'c', mod: true }, true)).toBe(true)
    expect(matchesChord(key('К', { shiftKey: true }, 'KeyR'), { key: 'r', shift: true }, true)).toBe(true)
    expect(matchesChord(key('х', { metaKey: true }, 'BracketLeft'), { key: '[', mod: true }, true)).toBe(true)
    /* AZERTY's A sits on KeyQ and Dvorak's J on KeyC: the letter typed wins */
    expect(matchesChord(key('a', { metaKey: true }, 'KeyQ'), { key: 'a', mod: true }, true)).toBe(true)
    expect(matchesChord(key('a', { metaKey: true }, 'KeyQ'), { key: 'q', mod: true }, true)).toBe(false)
    expect(matchesChord(key('j', { metaKey: true }, 'KeyC'), { key: 'c', mod: true }, true)).toBe(false)
  })

  it('keeps named keys and characters with no Latin key as they are', () => {
    expect(pressedKey({ key: 'Escape', code: 'Escape' })).toBe('escape')
    expect(pressedKey({ key: 'ß', code: 'IntlBackslash' })).toBe('ß')
    expect(pressedKey({ key: 'Я', code: 'KeyZ' })).toBe('z')
  })

  it('passes over an event with no key, as autofill dispatches', () => {
    const autofill = { code: '', metaKey: true, ctrlKey: false, altKey: false, shiftKey: false } as KeyboardEvent
    expect(matchesChord(autofill, { key: 'k', mod: true }, true)).toBe(false)
    expect(isSelectAllShortcut(autofill)).toBe(false)
    expect(pressedKey(autofill)).toBe('')
  })

  it('keeps a Mac-only chord off other systems', () => {
    expect(matchesChord(key('c', { ctrlKey: true }), { key: 'c', ctrl: true, macOnly: true }, false)).toBe(false)
    expect(matchesChord(key('c', { ctrlKey: true }), { key: 'c', ctrl: true, macOnly: true }, true)).toBe(true)
  })
})

describe('chordHint', () => {
  it('writes Mac glyphs in the usual order', () => {
    expect(chordHint({ code: 'KeyG', mod: true, alt: true }, true)).toBe('⌥⌘G')
    expect(chordHint({ code: 'KeyH', alt: true, ctrl: true }, true)).toBe('⌃⌥H')
    expect(chordHint({ key: 'z', mod: true, shift: true }, true)).toBe('⇧⌘Z')
    expect(chordHint({ key: 'Backspace', mod: true }, true)).toBe('⌘⌫')
  })

  it('spells chords out elsewhere', () => {
    expect(chordHint({ key: 'k', mod: true, shift: true }, false)).toBe('Ctrl+Shift+K')
    expect(chordHint({ code: 'Slash', alt: true }, false)).toBe('Alt+/')
  })

  it('shows the first chord bound on this system', () => {
    expect(firstChord([{ key: 'c', ctrl: true, macOnly: true }], false)).toBeNull()
    expect(firstChord([{ key: 'c', ctrl: true, macOnly: true }, { key: 'x' }], false)).toEqual({ key: 'x' })
  })
})
