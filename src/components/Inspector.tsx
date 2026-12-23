import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import type { Frame, FrameHeightMode } from '../../shared/types'
import { useStore } from '../lib/store'
import { useFrameHtmlEditor } from '../hooks/use-frame-html-editor'
import { beginMutation } from '../lib/editorMutation'
import { api, errorMessage } from '../lib/api'
import { beginFrameSave, useFrameSaves } from '../lib/frameSaves'
import {
  copyFramePng,
  downloadFrameExport,
  downloadFrameHtml,
  downloadFramesPdf,
  useFrameExporting,
} from '../lib/frameExport'
import { setExportSettings, useExportSettings } from '../lib/exportSettings'
import { fitExportScale, formatExportScale } from '../../shared/exportScale'
import { ExportOptions, FRAME_FORMATS } from './ExportOptions'
import { commitFrameEdit } from '../lib/frameMutations'
import { deleteFrameTracked, recordUpdate } from '../lib/history'
import { setFramesLocked } from '../lib/layerEdits'
import { FrameHistoryModal } from './FrameHistoryModal'
import { FrameApprovalControl } from './FrameApproval'
import { cn } from '@/lib/utils'
import { Panel, PanelClose, PanelHeader, type PanelSurface } from './ui/panel'
import {
  CopyIcon,
  DownloadIcon,
  EyeIcon,
  EyeClosedIcon,
  FrameIcon,
  Grid2x2Icon,
  LockIcon,
  RotationIcon,
} from './ui/icons'
import {
  DropdownMenu,
  DropdownMenuCaption,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { IconButton } from './ui/icon-button'
import { Button } from './ui/button'
import { Spinner } from './ui/toast'
import { Input } from './ui/input'
import { Textarea } from './ui/textarea'
import { NumberField, PropertyScrubContext, PropertySection, SelectField, StaticField } from './ui/property-field'
import { DEFAULT_BLEED_MM, PAPER_SIZES, trimSizeMm } from '../../shared/printSizes'
import { screenSizeFor } from '../../shared/frameSizes'
import { frameTemplateGroups } from '../lib/frameTemplates'
import { normalizeRotation } from '../../shared/frameRotation'
import { MIN_FRAME_SIZE } from '../lib/frameResize'
import { useT } from '../lib/i18n'
import { trackExport, trackPngCopy } from '../lib/exportEvents'
import {
  onFrameChange,
  readFrameFill,
  styleElement,
  styleGesture,
  type FrameFill,
  type StylePatch,
} from '../lib/frameBridge'
import { isCanvasElement } from '../lib/drawing'
import { SlotDraftRecovery } from './ComponentSection'
import { FillSection } from './ElementPanel'

/* the rail's filled buttons: a grey well, 28px, tall enough to hit on a phone */
const fillBtn = 'h-7 rounded-row bg-sub px-2 text-label font-normal text-ink hover:bg-paper-deep max-md:min-h-10'
/* half the row less half the gap; a label wider than that wraps the button onto a line of its own */
const codeBtn = 'grow basis-[calc(50%_-_0.1875rem)] gap-1.5'
/* the position and size fields, tall enough to hit on a phone */
const boxField = 'max-md:h-10 max-md:min-h-10'

type BoxKey = 'x' | 'y' | 'width' | 'height' | 'rotation'
type FrameBox = Pick<Frame, BoxKey>
const BOX_KEYS: readonly BoxKey[] = ['x', 'y', 'width', 'height', 'rotation']

function boxOf(frame: Frame): FrameBox {
  return { x: frame.x, y: frame.y, width: frame.width, height: frame.height, rotation: frame.rotation ?? 0 }
}

export function Inspector({
  frame,
  surface = 'floating',
  className,
  style,
}: {
  frame: Frame
  /* 'inline' when the inspector is filling a mobile Sheet */
  surface?: PanelSurface
  className?: string
  style?: CSSProperties
}) {
  const t = useT()
  const { draft, saveState, htmlReady, onHtmlChange, setEditing } = useFrameHtmlEditor(frame)
  const [copiedUrl, setCopiedUrl] = useState(false)
  /* a PDF can take a while, and the button is where the person is looking,
     so it says so until the export lands */
  const exporting = useFrameExporting(frame.id)
  const exportSettings = useExportSettings()
  /* what the frame actually renders at: a huge frame caps a large pick */
  const exportScale = fitExportScale(frame, exportSettings.scale)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [htmlCopy, setHtmlCopy] = useState<'idle' | 'copied' | 'failed'>('idle')
  const actorBacked = useStore((s) => s.canvas?.frameStore === 'actor')
  const frameSaving = useFrameSaves((state) => !!state.pending[frame.id])
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const copyTimer = useRef<number | null>(null)
  const [copyFrame, setCopyFrame] = useState(frame.id)
  if (copyFrame !== frame.id) {
    setCopyFrame(frame.id)
    setHtmlCopy('idle')
    setCopiedUrl(false)
  }
  /* the frame as it was when a scrub began: the drag previews in the store
     and this is what one undo step and one save are measured against */
  const scrubStart = useRef<{ id: string; box: FrameBox; key: BoxKey | null; value: number | undefined } | null>(null)

  /* the confirmation timer must not fire after the panel is gone */
  useEffect(
    () => () => {
      if (copyTimer.current) window.clearTimeout(copyTimer.current)
    },
    [],
  )

  async function copyHtml() {
    /* one timer only, so an older copy can't clear the newest tick early */
    if (copyTimer.current) window.clearTimeout(copyTimer.current)
    try {
      await navigator.clipboard.writeText(draft)
      setHtmlCopy('copied')
      copyTimer.current = window.setTimeout(() => setHtmlCopy('idle'), 1500)
    } catch (caught) {
      console.error(caught)
      /* a failure stays up until the next attempt, so it can be read */
      setHtmlCopy('failed')
    }
  }

  function commitMeta(patch: Partial<Frame>) {
    commitFrameEdit(frame.id, frame, patch)
  }

  async function changeHeightMode(mode: FrameHeightMode) {
    if (useFrameSaves.getState().pending[frame.id]) return
    const mutation = beginMutation()
    const finish = beginFrameSave(frame.id)
    try {
      const saved = await mutation.track(api.updateFrame(frame.id, { heightMode: mode }))
      if (!mutation.current()) return
      const store = useStore.getState()
      const current = store.canvas?.frames.find((item) => item.id === frame.id)
      if (current && current.updatedAt <= saved.updatedAt) store.upsertFrame(saved)
      recordUpdate(
        frame.id,
        { height: frame.height, heightMode: frame.heightMode ?? 'fixed' },
        { height: saved.height, heightMode: saved.heightMode ?? 'fixed' },
        true,
      )
    } catch (err) {
      if (mutation.current()) useStore.getState().pushNotice(errorMessage(err, t('inspector.saveFailed')))
    } finally {
      finish()
    }
  }

  /* a typed value commits at once; a scrubbed one only previews, and the
     gesture's end commits the whole drag. Only the scrubbed field belongs to
     the gesture: a teammate's move of the same frame meanwhile is theirs, and
     another field committed mid-drag (Tab out of a typed X) is its own edit */
  function editBox(patch: Partial<FrameBox>) {
    const scrub = scrubStart.current
    const key = BOX_KEYS.find((k) => k in patch)
    if (!key) return
    if (scrub) scrub.key ??= key
    if (scrub?.key === key) {
      scrub.value = patch[key]
      useStore.getState().patchFrameLocal(scrub.id, { [key]: patch[key] })
    } else commitMeta(patch)
  }
  const boxScrub = {
    onStart: () => {
      scrubStart.current = { id: frame.id, box: boxOf(frame), key: null, value: undefined }
    },
    onEnd: (cancel: boolean) => {
      const scrub = scrubStart.current
      scrubStart.current = null
      if (!scrub?.key) return
      const { id, key } = scrub
      const from = scrub.box[key]
      const store = useStore.getState()
      if (cancel) {
        store.patchFrameLocal(id, { [key]: from })
        return
      }
      /* the gesture's own latest value, not the store's: a save or broadcast
         landing mid-drag (another field's commit, a teammate) puts the
         server's frame in the store, and that still carries the old size */
      const to = scrub.value
      if (to === undefined || to === from) return
      /* a frame a teammate deleted mid-drag has nothing to commit to */
      if (!store.canvas?.frames.some((f) => f.id === id)) return
      commitFrameEdit(id, { [key]: from }, { [key]: to }, true)
    },
  }

  return (
    <Panel
      surface={surface}
      className={cn(
        surface === 'floating' && 'top-2.5 bottom-3.5 w-[244px] transition-[right] duration-150',
        surface === 'docked' && 'w-[244px] border-l',
        'max-md:overflow-y-auto max-md:overscroll-contain',
        className,
      )}
      style={style}
    >
      <PanelHeader className="pl-2.5">
        <span className="flex min-w-0 flex-1 items-center gap-1.5">
          <FrameIcon className="size-3.5 flex-none text-ink-faint" />
          <NameInput key={frame.id} value={frame.name} onCommit={(v) => v.trim() && commitMeta({ name: v.trim() })} />
        </span>
        {/* closing keeps the frame selected and the slot shut: the next
            frame's name does not bring it back until the rail opens it */}
        <PanelClose onClick={() => useStore.getState().closeProperties()} />
      </PanelHeader>
      {frame.locked && (
        <div className="flex items-center justify-between gap-2 border-b border-line-soft bg-sub py-1.5 pr-2 pl-3">
          <span
            className="flex min-w-0 items-center gap-1.5 text-label text-ink-soft"
            title={t('inspector.lockedTitle')}
          >
            <LockIcon className="size-3 flex-none" />
            {t('inspector.locked')}
          </span>
          <Button
            variant="bare"
            className="h-6 rounded-row bg-surface px-2 text-label font-normal text-ink shadow-ring"
            onClick={() => setFramesLocked([frame], false)}
          >
            {t('inspector.unlock')}
          </Button>
        </div>
      )}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        <SlotDraftRecovery frameId={frame.id} />
        <InspectorGroup title={t('inspector.groupDevelopment')}>
          <FrameApprovalControl key={frame.id} frame={frame} hasUnsavedChanges={saveState === 'dirty'} />
        </InspectorGroup>
        {/* Reset the box drafts together so a typed value never carries over to another frame. */}
        <PropertyScrubContext.Provider key={frame.id} value={boxScrub}>
          <InspectorGroup title={t('inspector.sectionPosition')}>
            <div className="grid grid-cols-2 gap-1.5">
              <NumberField
                label={t('inspector.xPosition')}
                prefix="X"
                unit="px"
                min={-Infinity}
                value={frame.x}
                className={boxField}
                onCommit={(x) => editBox({ x })}
              />
              <NumberField
                label={t('inspector.yPosition')}
                prefix="Y"
                unit="px"
                min={-Infinity}
                value={frame.y}
                className={boxField}
                onCommit={(y) => editBox({ y })}
              />
            </div>
          </InspectorGroup>
          <InspectorGroup
            title={t('inspector.sectionLayout')}
            action={<FrameSizeMenu frame={frame} onPick={(size) => commitMeta(size)} />}
          >
            <div className="grid grid-cols-2 gap-1.5">
              <NumberField
                label={t('inspector.width')}
                prefix="W"
                unit="px"
                min={MIN_FRAME_SIZE}
                value={frame.width}
                className={boxField}
                onCommit={(width) => editBox({ width })}
              />
              <div className="flex min-w-0 flex-col gap-1">
                <NumberField
                  label={t('inspector.height')}
                  prefix="H"
                  unit="px"
                  min={MIN_FRAME_SIZE}
                  value={frame.height}
                  disabled={frame.heightMode === 'hug' || frameSaving}
                  className={boxField}
                  onCommit={(height) => editBox({ height })}
                />
                {actorBacked ? (
                  <Button
                    size="sm"
                    variant="bare"
                    disabled={frame.locked || !htmlReady || frameSaving}
                    onClick={() => void changeHeightMode('hug')}
                  >
                    {t('inspector.fitHeight')}
                  </Button>
                ) : (
                  <SelectField
                    label={t('inspector.heightSizing')}
                    value={frame.heightMode ?? 'fixed'}
                    options={[
                      { value: 'fixed', label: t('inspector.sizeFixed') },
                      { value: 'hug', label: t('inspector.sizeHug') },
                    ]}
                    disabled={frame.locked || !htmlReady || frameSaving}
                    className={boxField}
                    onChange={(mode) => void changeHeightMode(mode)}
                  />
                )}
              </div>
              <NumberField
                label={t('inspector.rotation')}
                prefix={<RotationIcon size="rail" />}
                unit="°"
                min={-Infinity}
                value={frame.rotation ?? 0}
                className={boxField}
                onCommit={(rotation) => editBox({ rotation: normalizeRotation(rotation) ?? 0 })}
              />
            </div>
            {frame.heightMode === 'hug' && frame.heightFitFailed && (
              <p className="mt-1.5 text-label text-ink-soft" role="status">
                {t('inspector.heightFitFailed')}
              </p>
            )}
            <PrintDimensions frame={frame} />
          </InspectorGroup>
        </PropertyScrubContext.Provider>
        {!frame.locked && !isCanvasElement(frame.html) && <FrameFillSection frame={frame} />}
        <InspectorGroup title={t('inspector.groupExport')}>
          <div className="grid grid-cols-2 gap-1.5">
            <div className="col-span-2">
              <ExportOptions value={exportSettings} onChange={setExportSettings} formats={FRAME_FORMATS} compact />
            </div>
            <Button
              variant="bare"
              className={cn(fillBtn, 'col-span-2 gap-1.5')}
              title={exporting ? t('inspector.exportingTitle') : t('inspector.exportImageTitle')}
              disabled={exporting}
              aria-busy={exporting}
              onClick={() => {
                trackExport(exportSettings.format, 1, 'inspector')
                if (exportSettings.format === 'pdf') void downloadFramesPdf(frame.canvasId, [frame])
                else void downloadFrameExport(frame, exportSettings.format, exportSettings.scale)
              }}
            >
              {exporting ? <Spinner className="size-3.5" /> : <DownloadIcon className="size-3.5" />}
              {exporting ? t('inspector.exporting') : t('inspector.export')}
            </Button>
            <Button
              variant="bare"
              className={cn(fillBtn, 'col-span-2')}
              title={t('inspector.copyPngTitle', { scale: formatExportScale(exportScale) })}
              onClick={() => {
                trackPngCopy('frame', 'inspector')
                void copyFramePng(frame, exportSettings.scale)
              }}
            >
              {t('inspector.copyPng')}
            </Button>
            <Button
              variant="bare"
              className={cn(fillBtn, 'col-span-2')}
              title={t('inspector.copyImageUrlTitle')}
              onClick={() => {
                navigator.clipboard.writeText(`${location.origin}/i/${frame.id}.png?scale=${exportScale}`).then(() => {
                  setCopiedUrl(true)
                  window.setTimeout(() => setCopiedUrl(false), 1500)
                }, console.error)
              }}
            >
              {copiedUrl ? t('common.copied') : t('inspector.copyImageUrl')}
            </Button>
          </div>
        </InspectorGroup>
        {/* a frame is its HTML: the editor is always there, last in the panel,
            so nobody has to find a toggle to see or change the code */}
        <section className="flex min-h-0 flex-col">
          <div className="border-b border-line-soft px-3 py-2">
            <h3 className="mb-1.5 flex h-5 items-center text-label font-normal text-ink-soft">{t('inspector.code')}</h3>
            {/* side by side at equal widths while both labels fit, else each on its own line */}
            <div className="flex flex-wrap gap-1.5">
              <Button
                variant="bare"
                className={cn(fillBtn, codeBtn)}
                title={t('inspector.copyHtmlTitle')}
                disabled={!htmlReady}
                onClick={copyHtml}
              >
                <CopyIcon className="size-3.5" />
                {htmlCopy === 'copied' ? t('common.copied') : t('common.copy')}
              </Button>
              <Button
                variant="bare"
                className={cn(fillBtn, codeBtn)}
                title={t('inspector.exportHtmlTitle')}
                onClick={() => downloadFrameHtml(frame, draft)}
              >
                <DownloadIcon className="size-3.5" />
                {t('inspector.saveHtml')}
              </Button>
            </div>
            {htmlCopy === 'failed' && (
              <p className="pt-2 text-caption text-accent-ink">{t('inspector.copyHtmlFailed')}</p>
            )}
          </div>
          <div className="relative flex min-h-0 flex-col">
            <Textarea
              ref={textareaRef}
              aria-label={t('inspector.editHtml')}
              variant="code"
              className="h-[320px] flex-none max-md:h-auto max-md:min-h-[160px] max-md:flex-1"
              value={htmlReady ? draft : ''}
              readOnly={!htmlReady}
              spellCheck={false}
              placeholder={htmlReady ? '<!doctype html>…' : t('stage.pageLoading')}
              onChange={(e) => onHtmlChange(e.target.value)}
              onFocus={() => setEditing(true)}
              onBlur={() => setEditing(false)}
            />
          </div>
        </section>
      </div>
      <footer className="flex flex-none items-center justify-between gap-2 border-t border-line-soft py-2 pr-2 pl-3">
        <span className="min-w-0 truncate text-caption text-ink-faint">
          {saveState === 'dirty'
            ? t('inspector.saving')
            : saveState === 'saved'
              ? t('inspector.saved')
              : t('inspector.lastEditBy', { name: frame.updatedBy })}
        </span>
        <span className="flex flex-none items-center gap-0.5">
          <Button
            variant="bare"
            size="sm"
            className="h-7 rounded-row px-2 text-label font-normal"
            onClick={() => setHistoryOpen(true)}
          >
            {t('inspector.history')}
          </Button>
          <Button
            variant="bare-danger"
            size="sm"
            className="h-7 rounded-row px-2 text-label font-normal"
            disabled={!!frame.locked}
            title={frame.locked ? t('inspector.unlockToDelete') : undefined}
            onClick={() => deleteFrameTracked(frame)}
          >
            {t('common.delete')}
          </Button>
        </span>
      </footer>
      {historyOpen && <FrameHistoryModal frame={frame} onClose={() => setHistoryOpen(false)} />}
    </Panel>
  )
}

/* a burst of render and font-load events shares one read, as the element panel's does */
const FILL_READ_DELAY_MS = 120

type FillRead = { frameId: string; fill: FrameFill }

/* Read the frame's fill into state. Every read takes a ticket, and only the
   newest one's answer lands: reads after an edit and after a render can
   come back out of order, and a stale answer must not move the field. */
function readFillInto(latest: { current: number }, frameId: string, setRead: (read: FillRead) => void) {
  const ticket = ++latest.current
  readFrameFill(frameId)
    .then((fill) => {
      if (fill && ticket === latest.current) setRead({ frameId, fill })
    })
    .catch(console.error)
}

/** The frame's Fill, as Figma's frame has one: the background of the root
 *  element that paints the frame, edited with the element panel's own Fill
 *  section (color, opacity, tokens, an image fill) through the live frame,
 *  so the edit is saved and undone like any style edit. */
function FrameFillSection({ frame }: { frame: Frame }) {
  const t = useT()
  const [read, setRead] = useState<FillRead | null>(null)
  const latest = useRef(0)
  const fill = read?.frameId === frame.id ? read.fill : null

  useEffect(() => {
    let timer: number | null = null
    const refresh = () => {
      if (timer) window.clearTimeout(timer)
      timer = window.setTimeout(() => readFillInto(latest, frame.id, setRead), FILL_READ_DELAY_MS)
    }
    readFillInto(latest, frame.id, setRead)
    const off = onFrameChange(frame.id, refresh)
    return () => {
      /* an answer still on its way belongs to the frame or document before */
      latest.current += 1
      off()
      if (timer) window.clearTimeout(timer)
    }
  }, [frame.id, frame.html])

  /* until the frame answers (its page loading, its iframe not up yet) */
  if (!fill)
    return (
      <PropertySection title={t('inspector.sectionFill')}>
        <StaticField>{t('inspector.fillReading')}</StaticField>
      </PropertySection>
    )
  if (fill.locked) return null
  const { selector } = fill

  function apply(styles: StylePatch) {
    styleElement(frame.id, selector, styles)
      .then(() => readFillInto(latest, frame.id, setRead))
      .catch(console.error)
  }
  function scrub(phase: 'begin' | 'commit' | 'cancel') {
    styleGesture(frame.id, selector, phase)
      .then(() => readFillInto(latest, frame.id, setRead))
      .catch(console.error)
  }

  return (
    <PropertyScrubContext.Provider
      value={{ onStart: () => scrub('begin'), onEnd: (cancel) => scrub(cancel ? 'cancel' : 'commit') }}
    >
      <FillSection frame={frame} selector={selector} info={{ ...fill, vector: null }} apply={apply} />
    </PropertyScrubContext.Provider>
  )
}

/** One titled block of the rail: a 12px grey heading over its controls. */
function InspectorGroup({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="border-b border-line-soft px-3 py-2">
      <div className="mb-1.5 flex h-5 items-center justify-between">
        <h3 className="text-label font-normal text-ink-soft">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  )
}

/** The frame's name, edited in place in the panel header. */
function NameInput({ value, onCommit }: { value: string; onCommit: (v: string) => void }) {
  const t = useT()
  const [draft, setDraft] = useState(value)
  /* a committed or remote value replaces whatever was being typed */
  const [seen, setSeen] = useState(value)
  if (seen !== value) {
    setSeen(value)
    setDraft(value)
  }
  return (
    <Input
      variant="bare"
      inputSize="auto"
      aria-label={t('inspector.frameName')}
      className="h-7 min-w-0 flex-1 truncate rounded-row px-1 text-body font-medium hover:bg-sub focus:bg-surface focus:shadow-elevation-1-focus md:text-body max-md:min-h-10"
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => draft !== value && onCommit(draft)}
      onKeyDown={(e) => e.key === 'Enter' && (e.target as HTMLInputElement).blur()}
    />
  )
}

/** The paper or screen size a frame is drawn at, if any: what the size menu checks. */
function frameSizeValue(frame: Frame): string | null {
  const trim = trimSizeMm(frame, DEFAULT_BLEED_MM)
  const paper = PAPER_SIZES.find((size) => trim.paper?.startsWith(size.label))
  if (paper) return `print:${paper.id}:${trim.paper?.endsWith('landscape') ? 'l' : 'p'}`
  const screen = screenSizeFor(frame)
  return screen ? `screen:${screen.id}` : null
}

/** The template button in the Layout header (as Padding's per-side button): screen and social sizes in px (shared/frameSizes.ts) and paper
 *  sizes plus the standard bleed (shared/printSizes.ts), one submenu per kind, the frame's own size checked. */
function FrameSizeMenu({ frame, onPick }: { frame: Frame; onPick: (size: { width: number; height: number }) => void }) {
  const t = useT()
  const value = frameSizeValue(frame) ?? ''
  const pick = (next: string) => {
    for (const group of frameTemplateGroups) {
      const template = group.items.find((item) => item.value === next)
      if (template) {
        onPick({ width: template.width, height: template.height })
        return
      }
    }
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild disabled={frame.locked}>
        <Button
          variant="bare"
          size="icon-sm"
          className="size-5 rounded-tag text-ink-faint data-[state=open]:bg-paper-deep data-[state=open]:text-ink"
          aria-label={t('inspector.frameSize')}
          title={t('inspector.frameSize')}
        >
          <Grid2x2Icon size="rail" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent width="md">
        <DropdownMenuCaption>{t('inspector.frameSize')}</DropdownMenuCaption>
        <DropdownMenuRadioGroup value={value} onValueChange={pick}>
          {frameTemplateGroups.map((group) => (
            <DropdownMenuSub key={group.label}>
              <DropdownMenuSubTrigger>
                {t(group.label)}
                {group.items.some((item) => item.value === value) && (
                  <span className="ml-auto text-caption text-ink-faint">
                    {group.items.find((item) => item.value === value)?.label}
                  </span>
                )}
              </DropdownMenuSubTrigger>
              <DropdownMenuSubContent
                width="md"
                className="max-h-[min(420px,var(--radix-dropdown-menu-content-available-height))] overflow-y-auto"
              >
                {group.items.map((item) => (
                  <DropdownMenuRadioItem key={item.value} value={item.value} description={item.detail}>
                    {item.label}
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuSubContent>
            </DropdownMenuSub>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function PrintDimensions({ frame }: { frame: Frame }) {
  const t = useT()
  const shown = useStore((s) => s.viewOptions.printGuides)
  const toggle = useStore((s) => s.toggleViewOption)
  const trim = trimSizeMm(frame, DEFAULT_BLEED_MM)
  if (!trim.paper) return null
  return (
    <div className="mt-1.5 flex items-center justify-between gap-1 px-0.5 text-caption text-ink-faint">
      <p>
        {t('inspector.paperTrim', {
          width: Math.round(trim.width * 10) / 10,
          height: Math.round(trim.height * 10) / 10,
          bleed: DEFAULT_BLEED_MM,
        })}
      </p>
      <IconButton
        size="sm"
        aria-label={shown ? t('canvas.hidePrintGuides') : t('canvas.showPrintGuides')}
        onClick={() => toggle('printGuides')}
      >
        {shown ? <EyeIcon size="rail" /> : <EyeClosedIcon size="rail" />}
      </IconButton>
    </div>
  )
}
