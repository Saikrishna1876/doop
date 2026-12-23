import { create } from 'zustand'

/** The stage's camera: a world point lands on screen at `world × zoom + (x, y)`. */
export interface Viewport {
  x: number
  y: number
  zoom: number
}

/* The camera has a store of its own, apart from `useStore`: it changes on every pan and zoom step, and every
   `useStore` selector (thousands on a large canvas, one set per FrameView and layer row) runs on every `useStore`
   update. Here a camera step wakes only what subscribes to the camera: the Stage's DOM writes, the rulers, parked
   frames and the few readouts drawn at the zoom. Write it through `useStore`'s `setViewport` (an ordinary move,
   which ends a follow) or `setViewportFollowing`; read it with `useCamera.getState().viewport`. */
export const useCamera = create<{
  viewport: Viewport
  /** Ending a follow leaves its camera on screen. Only local moves belong in the saved view. */
  source: 'local' | 'follow' | 'reset'
}>(() => ({ viewport: { x: 0, y: 0, zoom: 1 }, source: 'reset' }))
