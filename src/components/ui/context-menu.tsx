import * as React from 'react'
import * as ContextMenuPrimitive from '@radix-ui/react-context-menu'

import { cn } from '@/lib/utils'
import { menuItemVariants } from './menu'
import { ChevronRightIcon } from './icons'
import { ErrorBoundary } from './error-boundary'
import type { VariantProps } from 'class-variance-authority'

/* Right-click menus on Radix: it owns the pointer anchor, the collision
   flipping, focus (the menu takes it on open and hands it back on close),
   arrow-key roving and typeahead — all of which the hand-rolled portal this
   replaces did not have. The look comes from the same recipes as `Menu`, so
   the canvas menus and the account menu stay one design.

   Content is portalled to the body, so it positions in screen coordinates and
   the zoomed `.world` transform underneath never scales it. */

const ContextMenu = ContextMenuPrimitive.Root
const ContextMenuTrigger = ContextMenuPrimitive.Trigger

function ContextMenuContent({ className, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Content>) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.Content
        data-slot="context-menu-content"
        collisionPadding={8}
        className={cn(
          'z-[70] min-w-[190px] rounded-[12px] bg-surface p-1.5 shadow-pop',
          'animate-[chip-in_0.18s_ease] data-[state=closed]:animate-none',
          className,
        )}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  )
}

function ContextMenuItem({
  className,
  tone,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.Item> & VariantProps<typeof menuItemVariants>) {
  return (
    <ContextMenuPrimitive.Item
      data-slot="context-menu-item"
      className={cn(
        menuItemVariants({ tone }),
        /* Radix drives hover AND keyboard focus through data-highlighted, so
           the two states cannot drift apart */
        'cursor-pointer outline-none data-[highlighted]:bg-sub data-[disabled]:pointer-events-none data-[disabled]:text-ink-faint',
        tone === 'danger' && 'data-[highlighted]:bg-accent-ink/10',
        className,
      )}
      {...props}
    />
  )
}

function ContextMenuSeparator({ className, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Separator>) {
  return (
    <ContextMenuPrimitive.Separator
      data-slot="context-menu-separator"
      className={cn('my-1.5 h-px bg-line-soft', className)}
      {...props}
    />
  )
}

const ContextMenuSub = ContextMenuPrimitive.Sub

/* A row that opens a submenu to its side (Copy/Paste as, Move to page). */
function ContextMenuSubTrigger({
  className,
  children,
  ...props
}: React.ComponentProps<typeof ContextMenuPrimitive.SubTrigger>) {
  return (
    <ContextMenuPrimitive.SubTrigger
      data-slot="context-menu-sub-trigger"
      className={cn(
        menuItemVariants(),
        'cursor-pointer outline-none data-[highlighted]:bg-sub data-[state=open]:bg-sub data-[disabled]:pointer-events-none data-[disabled]:text-ink-faint',
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon width={14} height={14} aria-hidden className="ml-auto text-ink-faint" />
    </ContextMenuPrimitive.SubTrigger>
  )
}

function ContextMenuSubContent({ className, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.SubContent>) {
  return (
    <ContextMenuPrimitive.Portal>
      <ContextMenuPrimitive.SubContent
        data-slot="context-menu-sub-content"
        sideOffset={6}
        collisionPadding={8}
        className={cn('z-[70] min-w-[190px] rounded-[12px] bg-surface p-1.5 shadow-pop', className)}
        {...props}
      />
    </ContextMenuPrimitive.Portal>
  )
}

/* ---------------------------------------------------------------------------
   One menu for a whole area.

   A `<ContextMenu>` per frame and per Layers row was a Radix tree each, some
   23 fibers mounted whether or not it ever opened: 800 of them on a 400-frame
   canvas. A `ContextMenuArea` (the stage, the Layers tree) is one Radix
   trigger around everything in it instead, and a component keeps its own
   menu with `useContextMenu`:

     const openMenu = useContextMenu(() => <FrameContextMenu frame={frame} at={menuAt} />, {
       onOpenChange: (open) => { … select the frame … },
     })
     <div onContextMenu={(e) => { menuAt.current = …; openMenu(e) }}>…</div>

   `openMenu(e)` claims the right-click, the first claim of an event winning
   (the innermost element's). The event goes on up to the area's trigger, and
   Radix opens the menu there, at the pointer. A right-click nobody claims
   opens no menu, nor the browser's: an element that wants the browser's (a
   text field) stops the event before it gets there.

   `render` runs in the area's tree, so it reads its arguments and the store,
   not a context of its component's. It is drawn once the right-click's own
   state changes have rendered, and again on each render of its component
   while open. It stays mounted after the menu closes, until another opens:
   a dialog its items opened outlives the menu. ---------------------------- */

type MenuOwner = {
  render: () => React.ReactNode
  onOpenChange?: (open: boolean) => void
  /** the area showing this menu, once one has */
  area?: Area
}

type Area = {
  /** the owner rendered: show its menu as it is now, if it is open */
  refresh: (owner: MenuOwner) => void
  /** the owner unmounted: close and drop its menu, if it is the one shown */
  release: (owner: MenuOwner) => void
}

/* which menu each right-click is for */
const claims = new WeakMap<Event, MenuOwner>()

function ContextMenuArea({ children }: { children: React.ReactElement }) {
  const [open, setOpen] = React.useState(false)
  const [content, setContent] = React.useState<React.ReactNode>(null)
  /* bumped on each open: the effect below draws the new owner's menu */
  const [opened, setOpened] = React.useState(0)
  const owner = React.useRef<MenuOwner | null>(null)
  const isOpen = React.useRef(false)
  /* where a touch began: Radix's long press opens with no `contextmenu`, so
     one is sent there, for the component under it to claim */
  const touch = React.useRef<{ target: EventTarget; x: number; y: number } | null>(null)
  const [area] = React.useState<Area>(() => ({
    refresh(from) {
      if (isOpen.current && owner.current === from) setContent(from.render())
    },
    release(from) {
      if (owner.current !== from) return
      owner.current = null
      isOpen.current = false
      setOpen(false)
      setContent(null)
    },
  }))

  /* a parent's layout effect runs after its children's: the owner has handed
     over the render that reads what its right-click set */
  React.useLayoutEffect(() => {
    if (opened) setContent(owner.current?.render() ?? null)
  }, [opened])

  return (
    <ContextMenuPrimitive.Root
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          isOpen.current = false
          setOpen(false)
          return owner.current?.onOpenChange?.(false)
        }
        /* a long press: a right-click where it began */
        const at = touch.current
        if (!isOpen.current && at)
          at.target.dispatchEvent(
            new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: at.x, clientY: at.y }),
          )
      }}
    >
      <ContextMenuPrimitive.Trigger
        asChild
        onPointerDown={(e) => {
          touch.current = e.pointerType === 'mouse' ? null : { target: e.target, x: e.clientX, y: e.clientY }
        }}
        onContextMenu={(e) => {
          const claim = claims.get(e.nativeEvent)
          /* nobody's: no menu, and not the browser's either */
          if (!claim) return e.preventDefault()
          const switched = owner.current !== claim
          if (isOpen.current && switched) owner.current?.onOpenChange?.(false)
          if (!isOpen.current || switched) claim.onOpenChange?.(true)
          if (switched) setContent(null)
          claim.area = area
          owner.current = claim
          isOpen.current = true
          setOpen(true)
          setOpened((n) => n + 1)
        }}
      >
        {children}
      </ContextMenuPrimitive.Trigger>
      {/* a menu that fails to draw is kept to itself, as it was inside its frame's boundary; the next open tries again */}
      <ErrorBoundary resetKey={opened}>{content}</ErrorBoundary>
    </ContextMenuPrimitive.Root>
  )
}

/**
 * The context menu of the component calling it, opened by the handler it
 * returns: call it from an `onContextMenu` inside a `ContextMenuArea`, after
 * anything the right-click sets up. `render` gives the menu
 * (`<ContextMenuContent>` and its items); `onOpenChange` hears it open and
 * close.
 */
function useContextMenu(
  render: () => React.ReactNode,
  options: { onOpenChange?: (open: boolean) => void } = {},
): (event: React.MouseEvent) => void {
  /* this component's menu: one object for its lifetime */
  const owner = React.useRef<MenuOwner>({ render })
  const { onOpenChange } = options
  React.useLayoutEffect(() => {
    owner.current.render = render
    owner.current.onOpenChange = onOpenChange
    owner.current.area?.refresh(owner.current)
  })
  React.useLayoutEffect(() => {
    const mine = owner.current
    return () => mine.area?.release(mine)
  }, [])
  return React.useCallback((event: React.MouseEvent) => {
    if (!claims.has(event.nativeEvent)) claims.set(event.nativeEvent, owner.current)
  }, [])
}

export {
  ContextMenuArea,
  useContextMenu,
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSub,
  ContextMenuSubTrigger,
  ContextMenuSubContent,
}
