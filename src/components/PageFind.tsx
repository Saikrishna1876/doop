import { useMemo, useState } from 'react'
import { useStore } from '../lib/store'
import { findInPages, type NameMatch } from '../lib/pageFind'
import { useT } from '@/lib/i18n'
import { cn } from '@/lib/utils'
import { IconButton } from './ui/icon-button'
import { FrameIcon, PageIcon, XIcon } from './ui/icons'
import { PanelBody } from './ui/panel'
import { Pressable } from './ui/pressable'
import { SearchField } from './ui/search-field'

const NO_FRAMES: never[] = []

/** The name with its matched slice marked. */
function Highlight({ text, match }: { text: string; match: NameMatch | null }) {
  if (!match) return <>{text}</>
  return (
    <>
      {text.slice(0, match.start)}
      <mark className="rounded-tag bg-brand/20 text-inherit">{text.slice(match.start, match.end)}</mark>
      {text.slice(match.end)}
    </>
  )
}

/**
 * Find in the Layers tab, opened from the Pages heading's magnifier as in Figma: it takes the place of the page
 * list and the layer tree, and finds pages and frames by name across every page. A page row opens the page; a
 * frame row selects the frame and flies to it, switching page first. Esc or the ✕ goes back to the lists.
 */
export function PageFind({ canvasId, onClose }: { canvasId: string; onClose: () => void }) {
  const t = useT()
  const [query, setQuery] = useState('')
  const pages = useStore((s) => (s.canvas?.id === canvasId ? s.canvas.pages : undefined))
  const frames = useStore((s) => (s.canvas?.id === canvasId ? s.canvas.frames : NO_FRAMES))
  const activePageId = useStore((s) => s.activePageId)
  const selectedIds = useStore((s) => s.selectedIds)
  const groups = useMemo(() => findInPages({ id: canvasId, pages, frames }, query), [canvasId, pages, frames, query])

  function openFrame(frameId: string) {
    const s = useStore.getState()
    s.select(frameId)
    /* the frame alone: `select` keeps an element picked in a frame already selected */
    s.pickElement(null, true)
    s.requestFlyTo(frameId)
  }

  const row = 'flex h-[27px] w-full min-w-0 items-center gap-1.5 rounded-row pr-2.5 text-left text-label'
  return (
    /* Esc anywhere in Find closes it, a focused result row too, and stops there: the canvas's own Esc (on window)
       would clear the selection a result just made. React's handler runs before the native event reaches window. */
    <div
      className="flex min-h-0 flex-1 flex-col"
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }}
    >
      <div data-slot="page-find" className="flex flex-none items-center gap-1 border-b border-line-soft px-2.5 py-2">
        <SearchField
          autoFocus
          className="min-w-0 flex-1"
          value={query}
          placeholder={t('panels.pagesFindPlaceholder')}
          aria-label={t('panels.pagesFind')}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
              const first = groups[0]
              if (!first) return
              e.preventDefault()
              const frame = first.frames[0]
              if (frame) openFrame(frame.frame.id)
              else useStore.getState().setActivePage(first.page.id)
            }
          }}
        />
        <IconButton size="sm" aria-label={t('panels.pagesFindClose')} onClick={onClose}>
          <XIcon width={14} height={14} aria-hidden />
        </IconButton>
      </div>
      <PanelBody className="px-2 py-1.5">
        {query.trim() && groups.length === 0 && (
          <div className="px-3 py-6 text-center text-label text-ink-faint">
            {t('panels.layersNoMatch', { query: query.trim() })}
          </div>
        )}
        {groups.map(({ page, match, frames: hits }) => (
          <section key={page.id} data-find-page={page.id} className="pb-1">
            <Pressable
              className={cn(
                row,
                'pl-2.5 text-ink-soft hover:bg-sub',
                page.id === activePageId && 'font-medium text-ink',
              )}
              aria-current={page.id === activePageId ? 'page' : undefined}
              onClick={() => useStore.getState().setActivePage(page.id)}
            >
              <PageIcon className="size-3.5 flex-none text-ink-faint" />
              <span className="truncate">
                <Highlight text={page.name} match={match} />
              </span>
            </Pressable>
            {hits.map(({ frame, match: frameMatch }) => (
              <Pressable
                key={frame.id}
                data-find-frame={frame.id}
                className={cn(
                  row,
                  'pl-7 text-ink-soft hover:bg-sub',
                  selectedIds.includes(frame.id) && 'bg-paper-deep text-ink hover:bg-paper-deep',
                  frame.hidden && 'opacity-50',
                )}
                onClick={() => openFrame(frame.id)}
              >
                <FrameIcon className="size-3.5 flex-none text-ink-faint" />
                <span className="truncate">
                  <Highlight text={frame.name} match={frameMatch} />
                </span>
              </Pressable>
            ))}
          </section>
        ))}
      </PanelBody>
    </div>
  )
}
