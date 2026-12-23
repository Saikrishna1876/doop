import * as React from 'react'
import * as PopoverPrimitive from '@radix-ui/react-popover'
import { cn } from '@/lib/utils'

const Popover = PopoverPrimitive.Root
const PopoverTrigger = PopoverPrimitive.Trigger
const PopoverClose = PopoverPrimitive.Close
/** What the content lines up with in place of the trigger: an element, or a
 *  `virtualRef` to anything with a bounding box. */
const PopoverAnchor = PopoverPrimitive.Anchor

/** A floating editor anchored to its trigger, with keyboard dismissal,
 * focus restoration and collision handling supplied by Radix. */
function PopoverContent({
  className,
  align = 'center',
  sideOffset = 8,
  ...props
}: React.ComponentProps<typeof PopoverPrimitive.Content>) {
  return (
    <PopoverPrimitive.Portal>
      <PopoverPrimitive.Content
        data-slot="popover-content"
        align={align}
        sideOffset={sideOffset}
        collisionPadding={12}
        className={cn(
          'z-[70] w-[min(280px,calc(100vw-24px))] max-h-(--radix-popover-content-available-height) overflow-y-auto rounded-panel bg-surface text-body text-ink shadow-pop outline-none',
          className,
        )}
        {...props}
      />
    </PopoverPrimitive.Portal>
  )
}

export { Popover, PopoverAnchor, PopoverTrigger, PopoverContent, PopoverClose }
