import { useEffect, useMemo, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { Frame } from '../../shared/types'
import { overlaySettings, type Interaction } from '../../shared/prototype'
import { useStore } from '../lib/store'
import { useCamera } from '../lib/camera'
import { inspectElement, onFrameChange } from '../lib/frameBridge'
import { elementInteractions, saveInteractions } from '../lib/prototype'
import { isLayerLocked } from '../lib/layerEdits'
import { useT } from '@/lib/i18n'

type Rect = { x: number; y: number; width: number; height: number }

/** Prototype mode, world space: where each anchored overlay of the picked
 *  element opens: a translucent
 *  box the size of the overlay frame, its top-left at the trigger's top-left
 *  plus the offset. Dragging the box sets the offset, one undo step a drag. */
export function PrototypeAnchorPreview() {
  const on = useStore((s) => s.prototypeMode)
  const picked = useStore((s) => s.selectedElement)
  const frame = useStore((s) => (picked ? s.canvas?.frames.find((f) => f.id === picked.frameId) : undefined))
  if (!on || !picked || !frame || frame.hidden) return null
  return <AnchorPreviews key={`${frame.id}:${picked.selector}`} frame={frame} selector={picked.selector} />
}

function AnchorPreviews({ frame, selector }: { frame: Frame; selector: string }) {
  const frames = useStore((s) => s.canvas?.frames)
  const [trigger, setTrigger] = useState<Rect | null>(null)
  const list = useMemo(() => elementInteractions(frame.html, selector) ?? [], [frame.html, selector])
  const anchored = list
    .map((interaction, index) => ({ interaction, index }))
    .filter(({ interaction }) => interaction.overlay?.position === 'anchor')
  const hasAnchored = anchored.length > 0

  useEffect(() => {
    if (!hasAnchored) return
    let live = true
    const read = () =>
      inspectElement(frame.id, selector)
        .then((info) => live && setTrigger(info ? info.rect : null))
        .catch(console.error)
    void read()
    const off = onFrameChange(frame.id, () => void read())
    return () => {
      live = false
      off()
    }
  }, [frame.id, selector, frame.updatedAt, hasAnchored])

  if (!trigger || !hasAnchored) return null
  return (
    <>
      {anchored.map(({ interaction, index }) => {
        const target = frames?.find((f) => f.id === interaction.target)
        if (!target) return null
        return (
          <AnchorBox
            key={index}
            frame={frame}
            selector={selector}
            index={index}
            interaction={interaction}
            target={target}
            trigger={trigger}
          />
        )
      })}
    </>
  )
}

function AnchorBox({
  frame,
  selector,
  index,
  interaction,
  target,
  trigger,
}: {
  frame: Frame
  selector: string
  index: number
  interaction: Interaction
  target: Frame
  trigger: Rect
}) {
  const zoom = useCamera((s) => s.viewport.zoom)
  const t = useT()
  const { offset } = overlaySettings(interaction)
  /* the offset while a drag is under way, and where it started */
  const [drag, setDrag] = useState<{ startX: number; startY: number; x: number; y: number } | null>(null)
  const locked = isLayerLocked(frame, selector)
  const shown = drag ?? offset
  const left = frame.x + trigger.x + shown.x
  const top = frame.y + trigger.y + shown.y

  function onPointerDown(e: ReactPointerEvent<HTMLDivElement>) {
    if (e.button !== 0 || locked) return
    e.stopPropagation()
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    setDrag({ startX: e.clientX, startY: e.clientY, x: offset.x, y: offset.y })
  }
  /** The offset a drag has reached at this pointer position. */
  function draggedTo(e: ReactPointerEvent<HTMLDivElement>, start: { startX: number; startY: number }) {
    const z = useCamera.getState().viewport.zoom
    return {
      x: Math.round(offset.x + (e.clientX - start.startX) / z),
      y: Math.round(offset.y + (e.clientY - start.startY) / z),
    }
  }
  function onPointerMove(e: ReactPointerEvent<HTMLDivElement>) {
    if (!drag) return
    setDrag({ ...drag, ...draggedTo(e, drag) })
  }
  function onPointerUp(e: ReactPointerEvent<HTMLDivElement>) {
    if (!drag) return
    e.stopPropagation()
    /* from the release itself, not the last move's state: a move is not rendered
       before the next event arrives, so `drag` here can be a step behind */
    const next = draggedTo(e, drag)
    setDrag(null)
    if (next.x === offset.x && next.y === offset.y) return
    const live = useStore.getState().canvas?.frames.find((f) => f.id === frame.id) ?? frame
    const list = elementInteractions(live.html, selector)
    const current = list?.[index]
    if (!list || !current?.overlay) return
    saveInteractions(
      live,
      selector,
      list.map((item, i) => (i === index ? { ...current, overlay: { ...current.overlay!, offset: next } } : item)),
    )
  }

  return (
    <div
      className={`absolute z-[7] rounded-tag bg-brand/10 outline-dashed outline-brand ${locked ? 'pointer-events-none' : 'cursor-move'}`}
      style={{
        left,
        top,
        width: target.width,
        height: target.height,
        outlineWidth: 1.5 / zoom,
        outlineOffset: 0,
      }}
      title={t('panels.protoAnchorPreview', { name: target.name })}
      aria-label={t('panels.protoAnchorPreview', { name: target.name })}
      data-proto-anchor-preview={target.id}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => setDrag(null)}
    >
      <span
        className="pointer-events-none absolute top-0 left-0 origin-top-left rounded-tag bg-brand px-1 text-caption whitespace-nowrap text-white"
        style={{ transform: `translateY(-100%) scale(${1 / zoom})` }}
      >
        {target.name} · {shown.x}, {shown.y}
      </span>
    </div>
  )
}
