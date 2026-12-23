import type { PartFieldEdit } from './componentRuntime.ts'
import { singleValue, type StoredPart, type PropertyTemplate } from './propertyTemplate.ts'

type Field = PartFieldEdit['field']
type Assignment = PartFieldEdit['expected']

/** An absent style inherits, null removes the template declaration and a
 * literal replaces it. Text has no removal mode. Empty text is a literal. */
export function observePartField(template: PropertyTemplate, part: string, field: Field, current?: StoredPart) {
  const base = template?.field(part, field, current?.style)
  if (!base) return
  const value = field === 'text' ? current?.text : current?.style?.[field.style]
  const expected: Assignment =
    value === undefined ? { kind: 'inherit' } : value === null ? { kind: 'remove' } : { kind: 'literal', value }
  return { expected, expectedValue: value === undefined ? base.value : value }
}

export function changePartField(template: PropertyTemplate, edit: PartFieldEdit, current?: StoredPart) {
  const { part, field, expected, expectedValue, next } = edit
  const observed = observePartField(template, part, field, current)
  const unsupported = {
    kind: 'unsupported',
    reason: 'Choose an independent text or inline style field and a single value. Use inherit for the template value.',
  } as const
  if (!observed || !template) return unsupported
  if (
    expected.kind !== observed.expected.kind ||
    expectedValue !== observed.expectedValue ||
    (expected.kind === 'literal' && expected.value !== observed.expectedValue)
  )
    return { kind: 'conflict', reason: 'The part field changed.' } as const
  // Both directions must be representable to allow a later undo.
  for (const assignment of [expected, next]) {
    if (
      field === 'text' ? assignment.kind === 'remove' : assignment.kind === 'literal' && !singleValue(assignment.value)
    )
      return unsupported
  }
  const value = { ...current }
  if (field === 'text') {
    if (next.kind === 'literal') value.text = next.value
    else delete value.text
  } else {
    const style = { ...current?.style }
    if (next.kind === 'inherit') delete style[field.style]
    else style[field.style] = next.kind === 'remove' ? null : next.value
    if (Object.keys(style).length) value.style = style
    else delete value.style
  }
  const result = Object.keys(value).length ? value : undefined
  if (result && !template.accepts(part, result)) return unsupported
  const inverse = { ...edit, ...observePartField(template, part, field, result)!, next: expected }
  return { kind: 'change', value: result, inverse } as const
}
