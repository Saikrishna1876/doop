import { memo, useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { actionById } from '../lib/actions/registry'
import { matchesChord } from '../lib/actions/chords'
import { saveFramesHtml } from '../lib/actions/edits'
import { findInRuns, replaceInHtml, textRuns, type FindOptions } from '../lib/actions/findText'
import {
  FIND_TYPES,
  createTextIndex,
  findInCanvas,
  isResult,
  narrow,
  textRows,
  typeOf,
  type FindRow,
  type FindType,
  type NameMatch,
  type TextRow,
} from '../lib/find'
import { saveFrameHtml } from '../lib/layerEdits'
import { useCanvasFramesIgnoringBoxes, usePageFramesIgnoringBoxes, usePageLoading } from '../lib/pages'
import { canEditOpenCanvas, useStore } from '../lib/store'
import { useT, type PlainMessageKey } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { ActionHint } from './ActionMenuItem'
import { LayerIcon } from './LayerKindIcon'
import { Button } from './ui/button'
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from './ui/dropdown-menu'
import { IconButton } from './ui/icon-button'
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ComponentIcon,
  FrameIcon,
  ImageIcon,
  InstanceIcon,
  LayersIcon,
  LockIcon,
  PageIcon,
  SlidersVerticalIcon,
  TextIcon,
  VectorIcon,
  XIcon,
} from './ui/icons'
import { Input } from './ui/input'
import { PanelBody } from './ui/panel'
import { Pressable } from './ui/pressable'
import { SearchField } from './ui/search-field'

/* the rows drawn at first, and how many more each time the list is scrolled near its end or stepped past it */
const ROWS = 200
const NEAR_END = 400

const canReplace = (row: FindRow | undefined): row is TextRow =>
  row?.kind === 'text' && !row.frame.locked && !row.match.locked

/** A result to count and step to: the open page's own row is where the person already is. */
const isStep = (row: FindRow) => row.kind !== 'page' && isResult(row)

/** Shows a result on the canvas: opens the page, or picks the frame, layer or text's element and flies to its frame. */
function reveal(row: FindRow) {
  const s = useStore.getState()
  if (row.kind === 'page') return s.setActivePage(row.page.id)
  s.select(row.frame.id)
  const selector = row.kind === 'layer' ? row.node.selector : row.kind === 'text' ? row.match.selector : null
  /* the frame alone: `select` keeps an element picked in a frame already selected */
  s.pickElement(selector ? { frameId: row.frame.id, selector } : null, true)
  s.requestFlyTo(row.frame.id)
}

/**
 * Find, the canvas's one search (⌘F, ⌥⌘F with replace, or the Pages heading's magnifier): it takes the place of the
 * page list and the layer tree, and lists what matches among this page's frames, layers and text and the other pages'
 * names (`findInCanvas`). ↩ / ⇧↩ or ↓ / ↑ step through this page's results, each picked and flown to; a result on
 * another page is a click away, or ↩ when this page has none, since opening its page searches that one instead.
 * What to look for, and replacing it, are in the options menu. Esc or the ✕ goes back to the lists.
 */
export function FindPanel({ canvasId }: { canvasId: string }) {
  const t = useT()
  const request = useStore((s) => s.find)
  const query = useStore((s) => s.findQuery)
  const setQuery = useStore((s) => s.setFindQuery)
  const close = useStore((s) => s.closeFind)
  const canEdit = useStore((s) => canEditOpenCanvas(s))
  const pages = useStore((s) => (s.canvas?.id === canvasId ? s.canvas.pages : undefined))
  const components = useStore((s) => (s.canvas?.id === canvasId ? s.canvas.components : undefined))
  const activePageId = useStore((s) => s.activePageId)
  const frames = useCanvasFramesIgnoringBoxes()
  const pageFrames = usePageFramesIgnoringBoxes()
  const loading = usePageLoading()

  const [mode, setMode] = useState(request?.mode ?? 'find')
  const replacing = canEdit && mode === 'replace'
  const [type, setType] = useState<FindType | 'all'>('all')
  const [matchCase, setMatchCase] = useState(false)
  const [wholeWords, setWholeWords] = useState(false)
  const [replacement, setReplacement] = useState('')
  /* the result last stepped to, none until the first step */
  const [current, setCurrent] = useState<string | null>(null)
  const [limit, setLimit] = useState(ROWS)
  const [index] = useState(createTextIndex)
  const input = useRef<HTMLInputElement>(null)
  const options = useMemo<FindOptions>(() => ({ matchCase, wholeWords }), [matchCase, wholeWords])

  /* pressed again while open, ⌘F and ⌥⌘F switch between Find and Replace and put the keyboard back in the field: each
     press is a request of its own */
  const [seen, setSeen] = useState(request)
  if (seen !== request) {
    setSeen(request)
    if (request) setMode(request.mode)
  }
  useEffect(() => {
    input.current?.focus()
    input.current?.select()
  }, [request])

  const found = useMemo(
    () =>
      findInCanvas({
        canvas: { id: canvasId, pages, components },
        frames,
        activePageId,
        pageFrames,
        query,
        options,
        index,
      }),
    [canvasId, pages, components, frames, activePageId, pageFrames, query, options, index],
  )
  /* only text is replaced, so replacing lists nothing else */
  const { here, elsewhere } = useMemo(() => {
    if (!replacing && type === 'all') return found
    const keep = (row: FindRow) => (replacing ? row.kind === 'text' : typeOf(row) === type)
    return { here: narrow(found.here, keep), elsewhere: narrow(found.elsewhere, keep) }
  }, [found, replacing, type])
  const results = useMemo(() => here.filter(isStep), [here])
  const at = current === null ? -1 : results.findIndex((row) => row.key === current)
  /* one length for both lists: the other pages' starts once this page's is all there */
  const shown = Math.max(limit, here.findIndex((row) => row.key === current) + 50)
  const shownElsewhere = shown - here.length

  const go = useCallback((row: FindRow) => {
    setCurrent(row.key)
    reveal(row)
  }, [])

  function step(dir: 1 | -1) {
    const next = at === -1 ? (dir === 1 ? 0 : results.length - 1) : (at + dir + results.length) % results.length
    const row = results[next] ?? elsewhere.find(isResult)
    if (row) go(row)
  }

  /* the Edit menu's Find next / previous, subscribed anew each render so it steps from what is on screen. One is
     already waiting when it was picked on another tab, which is what brought Find back */
  useEffect(() => {
    const take = () => {
      const dir = useStore.getState().findStep
      if (!dir) return
      useStore.setState({ findStep: null })
      step(dir)
    }
    take()
    return useStore.subscribe(take)
  })

  /** Replaces the current match and goes to the next one; with none current yet, goes to the first. */
  function replaceOne() {
    const row = results[at]
    let later = results.slice(at + 1)
    const earlier = results.slice(0, Math.max(at, 0))
    if (canReplace(row)) {
      const replaced = replaceInHtml(row.frame.html, query, replacement, { ...options, only: row.n })
      if (replaced) {
        saveFrameHtml(row.frame, replaced.html)
        /* the frame's matches after the new text are numbered anew, so the next one is looked up, not counted */
        const now = textRows(row.frame, findInRuns(textRuns(replaced.html), query, options)).slice(replaced.next)
        later = [...now, ...later.filter((other) => other.kind !== 'page' && other.frame.id !== row.frame.id)]
      }
    }
    const next = [...later, ...earlier].find(canReplace)
    if (next) return go(next)
    setCurrent(null)
    input.current?.focus()
  }

  function replaceAll() {
    const byFrame = new Map(results.filter(canReplace).map((row) => [row.frame.id, row.frame]))
    let count = 0
    const changes = [...byFrame.values()].flatMap((frame) => {
      const replaced = replaceInHtml(frame.html, query, replacement, options)
      if (!replaced) return []
      count += replaced.count
      return [{ frame, html: replaced.html }]
    })
    saveFramesHtml(changes)
    if (count) useStore.getState().pushNotice(t('actions.replaced', { count }))
    /* with nothing left to replace the buttons go off, and focus on a disabled one is lost: Esc would not get here */
    input.current?.focus()
  }

  /* these keys are Find's wherever its focus is, a result row too, and stop here: on window, Esc would clear the
     selection a result just made and an arrow would nudge it. React's handler runs before the native event gets there */
  function onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    /* React bubbles the options menu's keys through here too, from outside the panel */
    if (e.defaultPrevented || e.nativeEvent.isComposing || !e.currentTarget.contains(e.target as Node)) return
    const pressed = (id: string) => !!actionById(id).keys?.some((chord) => matchesChord(e, chord))
    if (e.key === 'Escape') close()
    else if (e.key === 'ArrowDown') step(1)
    else if (e.key === 'ArrowUp') step(-1)
    else if (pressed('find')) useStore.getState().openFind('find')
    else if (pressed('find-replace') && canEdit) useStore.getState().openFind('replace')
    else return
    e.preventDefault()
    e.stopPropagation()
  }

  function startOver() {
    setCurrent(null)
    setLimit(ROWS)
  }

  /** Sets what the search looks for, which starts the steps over. */
  function changing<T>(set: (value: T) => void) {
    return (value: T) => {
      set(value)
      startOver()
    }
  }

  const asks = !!query.trim()
  return (
    <div
      role="search"
      aria-label={t('actions.findLabel')}
      data-slot="find"
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={onKeyDown}
    >
      <div className="flex flex-none flex-col gap-1.5 border-b border-line-soft px-2.5 py-2">
        <div className="flex items-center gap-1">
          <SearchField
            ref={input}
            className="min-w-0 flex-1"
            value={query}
            placeholder={t('actions.findPlaceholder')}
            aria-label={t('actions.findLabel')}
            onChange={(e) => {
              setQuery(e.target.value)
              startOver()
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
              e.preventDefault()
              step(e.shiftKey ? -1 : 1)
            }}
          />
          <FindOptionsMenu
            found={found.here}
            canReplace={canEdit}
            replacing={replacing}
            type={replacing ? 'text' : type}
            options={options}
            onMode={(next) => {
              changing(setMode)(next)
              setType('all')
            }}
            onType={(next) => {
              /* Replace is for text: any other kind is something to find */
              if (next !== 'text') setMode('find')
              changing(setType)(next)
            }}
            onMatchCase={changing(setMatchCase)}
            onWholeWords={changing(setWholeWords)}
            onClosed={() => input.current?.focus()}
          />
          <IconButton size="sm" aria-label={t('actions.closeFind')} onClick={close}>
            <XIcon width={14} height={14} aria-hidden />
          </IconButton>
        </div>
        {replacing && (
          <>
            <Input
              inputSize="sm"
              value={replacement}
              placeholder={t('actions.replacePlaceholder')}
              aria-label={t('actions.replacePlaceholder')}
              onChange={(e) => setReplacement(e.target.value)}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                e.preventDefault()
                replaceOne()
              }}
            />
            <div className="flex gap-1.5">
              <Button
                size="sm"
                className="flex-1 justify-center"
                disabled={!results.some(canReplace)}
                onClick={replaceOne}
              >
                {t('actions.replaceOne')}
              </Button>
              <Button
                size="sm"
                className="flex-1 justify-center"
                disabled={!results.some(canReplace)}
                onClick={replaceAll}
              >
                {t('actions.replaceAll')}
              </Button>
            </div>
          </>
        )}
      </div>
      {results.length > 0 && (
        <div className="flex h-8 flex-none items-center justify-between pr-2.5 pl-3.5 text-caption text-ink-faint">
          <span aria-live="polite" data-slot="find-count">
            {at === -1
              ? t('actions.findTotal', { count: results.length })
              : t('actions.findCount', { current: at + 1, total: results.length })}
          </span>
          <span className="flex">
            <IconButton size="sm" aria-label={t('actions.previousMatch')} onClick={() => step(-1)}>
              <ArrowUpIcon width={14} height={14} aria-hidden />
            </IconButton>
            <IconButton size="sm" aria-label={t('actions.nextMatch')} onClick={() => step(1)}>
              <ArrowDownIcon width={14} height={14} aria-hidden />
            </IconButton>
          </span>
        </div>
      )}
      <PanelBody
        className="px-2 pb-2"
        onScroll={({ currentTarget: list }) => {
          const left = list.scrollHeight - list.scrollTop - list.clientHeight
          if (left < NEAR_END && shown < here.length + elsewhere.length) setLimit(shown + ROWS)
        }}
      >
        {asks && !loading && !here.length && !elsewhere.length && (
          <p className="px-3 pt-6 pb-2 text-center text-label text-ink-faint">
            {t('actions.findNone', { query: query.trim() })}
          </p>
        )}
        {here.slice(0, shown).map((row) => (
          <ResultRow key={row.key} row={row} active={row.key === current} replacing={replacing} onPick={go} />
        ))}
        {elsewhere.length > 0 && shownElsewhere > 0 && (
          <>
            <h3 className="px-2.5 pt-4 pb-1 text-caption font-normal text-ink-faint">{t('actions.findElsewhere')}</h3>
            {elsewhere.slice(0, shownElsewhere).map((row) => (
              <ResultRow key={row.key} row={row} active={row.key === current} replacing={false} onPick={go} />
            ))}
          </>
        )}
        {!here.length && !elsewhere.length && (
          <p className="px-3 pt-2 text-center text-caption text-ink-faint">{t('actions.findScope')}</p>
        )}
      </PanelBody>
    </div>
  )
}

const TYPES: Record<FindType | 'all', { icon: ReactNode; label: PlainMessageKey }> = {
  all: { icon: <LayersIcon />, label: 'actions.findAll' },
  text: { icon: <TextIcon />, label: 'actions.findText' },
  frame: { icon: <FrameIcon />, label: 'actions.findFrame' },
  component: { icon: <ComponentIcon />, label: 'actions.findComponent' },
  instance: { icon: <InstanceIcon />, label: 'actions.findInstance' },
  image: { icon: <ImageIcon />, label: 'actions.findImage' },
  shape: { icon: <VectorIcon />, label: 'actions.findShape' },
}

/** What Find does with a query, behind one button as in Figma: find or replace, the kind to narrow to with how many
 *  of each this page has, and how strictly to match. The button stays lit while any of it is not the default. */
function FindOptionsMenu({
  found,
  canReplace,
  replacing,
  type,
  options,
  onMode,
  onType,
  onMatchCase,
  onWholeWords,
  onClosed,
}: {
  found: FindRow[]
  canReplace: boolean
  replacing: boolean
  type: FindType | 'all'
  options: FindOptions
  onMode: (mode: 'find' | 'replace') => void
  onType: (type: FindType | 'all') => void
  onMatchCase: (on: boolean) => void
  onWholeWords: (on: boolean) => void
  onClosed: () => void
}) {
  const t = useT()
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          size="sm"
          aria-label={t('actions.findOptions')}
          on={type !== 'all' || options.matchCase || options.wholeWords}
        >
          <SlidersVerticalIcon width={14} height={14} aria-hidden />
        </IconButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        width="md"
        align="start"
        onCloseAutoFocus={(e) => {
          e.preventDefault()
          onClosed()
        }}
      >
        {canReplace && (
          <>
            <DropdownMenuRadioGroup
              value={replacing ? 'replace' : 'find'}
              onValueChange={(next) => onMode(next as 'find' | 'replace')}
            >
              <DropdownMenuRadioItem check="start" value="find">
                {t('actions.findLabel')}
                <ActionHint id="find" />
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem check="start" value="replace">
                {t('actions.replaceOne')}
                <ActionHint id="find-replace" />
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuRadioGroup value={type} onValueChange={(next) => onType(next as FindType | 'all')}>
          <TypeItems found={found} />
        </DropdownMenuRadioGroup>
        <DropdownMenuSeparator />
        <DropdownMenuCheckboxItem checked={options.matchCase} onCheckedChange={onMatchCase}>
          {t('actions.matchCase')}
        </DropdownMenuCheckboxItem>
        <DropdownMenuCheckboxItem checked={options.wholeWords} onCheckedChange={onWholeWords}>
          {t('actions.wholeWords')}
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** The kinds, each with how many results it has. A component of its own, so only an open menu counts. */
function TypeItems({ found }: { found: FindRow[] }) {
  const t = useT()
  const results = found.filter(isStep)
  return (['all', ...FIND_TYPES] as const).map((type) => {
    const count = type === 'all' ? results.length : results.filter((row) => typeOf(row) === type).length
    return (
      <DropdownMenuRadioItem key={type} check="start" value={type}>
        <span className="grid size-4 flex-none place-items-center [&>svg]:size-3.5" aria-hidden>
          {TYPES[type].icon}
        </span>
        {t(TYPES[type].label)}
        {count > 0 && <span className="ml-auto text-ink-faint tabular-nums">{count}</span>}
      </DropdownMenuRadioItem>
    )
  })
}

/** The name with its matched slice marked. */
function Marked({ text, match }: { text: string; match: NameMatch | null }) {
  if (!match) return <>{text}</>
  return (
    <>
      {text.slice(0, match.start)}
      <Mark>{text.slice(match.start, match.end)}</Mark>
      {text.slice(match.end)}
    </>
  )
}

function Mark({ children }: { children: string }) {
  return <mark className="rounded-tag bg-brand/20 text-ink">{children}</mark>
}

const ResultRow = memo(function ResultRow({
  row,
  active,
  replacing,
  onPick,
}: {
  row: FindRow
  active: boolean
  replacing: boolean
  onPick: (row: FindRow) => void
}) {
  const t = useT()
  const ref = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (active) ref.current?.scrollIntoView({ block: 'nearest' })
  }, [active])
  const inside = row.kind === 'layer' || row.kind === 'text'
  const dimmed = row.kind !== 'page' && (!!row.frame.hidden || (row.kind === 'layer' && row.node.hidden))
  return (
    <Pressable
      ref={ref}
      data-find-row={row.kind}
      aria-current={active || undefined}
      onClick={() => onPick(row)}
      className={cn(
        'flex h-7 w-full min-w-0 items-center gap-1.5 rounded-row pr-2 text-left text-label text-ink-soft',
        inside ? 'pl-7' : 'pl-2.5',
        active ? 'bg-paper-deep text-ink' : 'hover:bg-sub',
        dimmed && 'opacity-50',
      )}
    >
      <span className="grid size-4 flex-none place-items-center text-ink-faint [&>svg]:size-3.5">
        {row.kind === 'page' ? (
          <PageIcon />
        ) : row.kind === 'frame' ? (
          row.shape ? (
            <LayerIcon node={row.shape} />
          ) : (
            <FrameIcon />
          )
        ) : row.kind === 'layer' ? (
          <LayerIcon node={row.node} />
        ) : (
          <TextIcon />
        )}
      </span>
      <span className="min-w-0 flex-1 truncate">
        {row.kind === 'text' ? (
          <>
            {row.match.before}
            <Mark>{row.match.text}</Mark>
            {row.match.after}
          </>
        ) : (
          <Marked
            text={row.kind === 'page' ? row.page.name : row.kind === 'frame' ? row.frame.name : row.name}
            match={row.match}
          />
        )}
      </span>
      {row.kind === 'layer' && row.context && (
        <span className="max-w-[50%] flex-none truncate text-caption text-ink-faint">{row.context}</span>
      )}
      {row.kind === 'text' && replacing && !canReplace(row) && (
        <LockIcon
          role="img"
          aria-hidden={undefined}
          aria-label={t('actions.replaceLocked')}
          className="size-3 flex-none text-ink-faint"
        />
      )}
    </Pressable>
  )
})
