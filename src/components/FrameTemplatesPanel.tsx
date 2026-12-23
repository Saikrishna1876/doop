import type { CSSProperties } from 'react'
import { saveDrawing } from '../lib/drawing'
import { frameCenterPosition, stageViewportSize } from '../lib/framePlacement'
import { frameTemplateGroups, type FrameTemplate } from '../lib/frameTemplates'
import { useT } from '../lib/i18n'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { useCamera } from '../lib/camera'
import type { StageInsets } from '../lib/viewFit'
import { ChevronRightIcon, FrameIcon } from './ui/icons'
import { Pressable } from './ui/pressable'
import { Panel, PanelClose, PanelHeader, type PanelSurface } from './ui/panel'
import { cn } from '../lib/utils'

export function FrameTemplatesPanel({
  surface,
  style,
  insets,
}: {
  surface: PanelSurface
  style: CSSProperties
  insets: StageInsets
}) {
  const t = useT()
  function create(template: FrameTemplate) {
    const state = useStore.getState()
    if (!state.canvas || state.tool !== 'frame' || !canEditOpenCanvas(state)) return
    const stage = stageViewportSize()
    const position = frameCenterPosition(
      useCamera.getState().viewport,
      {
        width: stage.width + insets.left - insets.right,
        height: stage.height + insets.top - insets.bottom,
      },
      template,
    )
    state.setTool('select')
    void saveDrawing(
      { tool: 'frame', ...position, width: template.width, height: template.height },
      { canvasId: state.canvas.id, pageId: state.activePageId },
      { name: template.label },
    )
  }
  return (
    <Panel
      surface={surface}
      style={style}
      aria-label={t('inspector.frameSize')}
      className={cn(
        'w-[244px]',
        surface === 'docked'
          ? 'border-l'
          : 'top-2.5 bottom-3.5 transition-[right] duration-150 max-md:top-14 max-md:bottom-auto max-md:max-h-[44svh]',
      )}
    >
      <PanelHeader>
        <span className="flex items-center gap-2">
          <FrameIcon size="rail" />
          {t('canvas.toolFrame')}
        </span>
        <PanelClose onClick={() => useStore.getState().setTool('select')} />
      </PanelHeader>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {frameTemplateGroups.map((group, index) => (
          <details key={group.label} open={index === 0} className="group border-b border-line-soft">
            <summary className="flex h-10 cursor-pointer list-none items-center gap-2 px-3 text-label font-medium text-ink hover:bg-sub [&::-webkit-details-marker]:hidden">
              <ChevronRightIcon className="size-3 text-ink-faint group-open:rotate-90" />
              {t(group.label)}
            </summary>
            <div className="pb-1">
              {group.items.map((item) => (
                <Pressable
                  key={item.value}
                  onClick={() => create(item)}
                  className="flex min-h-8 w-full items-center justify-between gap-2 px-3 pl-6 text-left text-label text-ink hover:bg-sub focus-visible:bg-sub"
                >
                  <span>{item.label}</span>
                  <span className="shrink-0 text-caption tabular-nums text-ink-soft">{item.detail}</span>
                </Pressable>
              ))}
            </div>
          </details>
        ))}
      </div>
    </Panel>
  )
}
