import { useSyncExternalStore } from 'react'

/* `max-md:` in JS, written as Tailwind writes it from --breakpoint-md in
   styles.css: below this the dashboard hides its sidebar, and the canvas leaves
   its wide layout. Change both together, and keep the rem and the `<`: a px or
   `max-width` query parts from `md:` at the boundary, or for anyone with a
   larger browser font size. */
export const MOBILE_QUERY = '(width < 56.3125rem)'

/* `phone:` in styles.css, word for word: change the two together. */
const PHONE_QUERY = '(width < 40rem), (width < 56.3125rem) and (pointer: coarse)'

/** How the canvas lays itself out:
 *  - phone: under 640px, or up to 900px on a touch screen
 *  - narrow: a desktop window up to 900px, as in a split pane
 *  - wide: past the `md:` boundary, on a touch screen too */
export type CanvasLayout = 'phone' | 'narrow' | 'wide'

/** The canvas layout for the window as it is now (`wide` outside a browser). */
export function readCanvasLayout(): CanvasLayout {
  try {
    if (window.matchMedia(PHONE_QUERY).matches) return 'phone'
    return window.matchMedia(MOBILE_QUERY).matches ? 'narrow' : 'wide'
  } catch {
    return 'wide'
  }
}

/** Calls back when the layout may have changed; returns the unsubscribe. */
export function subscribeCanvasLayout(onChange: () => void): () => void {
  const queries = [PHONE_QUERY, MOBILE_QUERY].map((query) => window.matchMedia(query))
  for (const query of queries) query.addEventListener('change', onChange)
  return () => {
    for (const query of queries) query.removeEventListener('change', onChange)
  }
}

/** The canvas layout, kept current as the window or the pointer changes. */
export function useCanvasLayout(): CanvasLayout {
  return useSyncExternalStore(subscribeCanvasLayout, readCanvasLayout, () => 'wide')
}
