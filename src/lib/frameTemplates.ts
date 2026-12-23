import { SCREEN_SIZES, type ScreenSizeGroup } from '../../shared/frameSizes'
import { DEFAULT_BLEED_MM, PAPER_SIZES, printFrameSize } from '../../shared/printSizes'
import type { PlainMessageKey } from './i18n'

export interface FrameTemplate {
  value: string
  label: string
  detail: string
  width: number
  height: number
}

const screenGroups = [
  ['phone', 'inspector.frameSizePhone'],
  ['tablet', 'inspector.frameSizeTablet'],
  ['desktop', 'inspector.frameSizeDesktop'],
  ['social', 'inspector.frameSizeSocial'],
] as const satisfies readonly (readonly [ScreenSizeGroup, PlainMessageKey])[]

/** Both the Frame tool and the Layout menu use the same sizes, including paper bleed. */
export const frameTemplateGroups: { label: PlainMessageKey; items: FrameTemplate[] }[] = [
  ...screenGroups.map(([group, label]) => ({
    label,
    items: SCREEN_SIZES.filter((size) => size.group === group).map(({ id, label, width, height }) => ({
      value: `screen:${id}`,
      label,
      detail: `${width} × ${height}`,
      width,
      height,
    })),
  })),
  ...(['p', 'l'] as const).map((orientation) => ({
    label: orientation === 'p' ? ('inspector.paperPortrait' as const) : ('inspector.paperLandscape' as const),
    items: PAPER_SIZES.map((paper) => {
      const landscape = orientation === 'l'
      const [w, h] = landscape ? [paper.height, paper.width] : [paper.width, paper.height]
      return {
        value: `print:${paper.id}:${orientation}`,
        label: paper.label,
        detail: `${w} × ${h} mm`,
        ...printFrameSize(paper, DEFAULT_BLEED_MM, landscape),
      }
    }),
  })),
]
