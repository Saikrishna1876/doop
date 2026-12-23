import { expect, expectTypeOf, it } from 'vitest'
import { composeFrameHtml } from '../shared/frameCompose.ts'
import type { ComposedHtml, ExpandedHtml, SourceHtml } from '../shared/frameHtml.ts'
import { restingHtml } from '../shared/frameRest.ts'
import { wakingHtml } from '../shared/frameWake.ts'

it('keeps source, expanded and display documents distinct even when no conversion changes the markup', () => {
  const original = '<main><b>Free HTML</b></main>'
  const source = restingHtml(original, [])
  const expanded = wakingHtml(source, [], 'plain frame')
  const composed = composeFrameHtml(expanded, { components: [], tokens: [], themes: [] })
  expectTypeOf(source).toEqualTypeOf<SourceHtml>()
  expectTypeOf(expanded).toEqualTypeOf<ExpandedHtml>()
  expectTypeOf(composed).toEqualTypeOf<ComposedHtml>()
  expectTypeOf(composed).not.toExtend<SourceHtml>()
  expectTypeOf(expanded).not.toExtend<SourceHtml>()
  expect([source, expanded, composed]).toEqual([original, original, original])
})
