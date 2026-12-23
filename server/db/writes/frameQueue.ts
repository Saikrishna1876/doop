import type { Frame } from '../../../shared/types.ts'
import { noteFailedWrite, swallow } from './lifecycle.ts'

/** The writer owns SQL and compaction. The queue owns debounce, generation
 * checks and retries. A write finishing late can only clear its own generation. */
export function createFrameQueue(writeFrameRow: (frame: Frame, mustLand: boolean) => Promise<void>) {
  /* Streaming appends update a frame's html on every chunk — debounce per frame
   so the DB sees one row write per burst, not one per keystroke of the reveal. */
  const frameTimers = new Map<string, NodeJS.Timeout>()
  const FRAME_DEBOUNCE_MS = 400

  /* Frames whose latest state is not yet in the database, by write
   generation: marked on every save, cleared only once a write that started
   at the latest generation succeeds. A frame stays dirty through its
   debounce, its write in flight and a failed write, and a dirty frame keeps
   its canvas loaded (store.evictIdle) — dropping it would lose the only
   copy, or reload the stored row over a newer one still being written. */
  const dirtyFrames = new Map<string, symbol>()

  /** writes of a frame on their way to the database, counted */
  const writesInFlight = new Map<string, number>()

  function markDirty(frameId: string) {
    dirtyFrames.set(frameId, Symbol())
  }

  /** Write the frame now and resolve once it is on disk, for a caller that
   *  must write something naming the frame's content afterwards. */
  async function saveFrameNow(f: Frame): Promise<void> {
    markDirty(f.id)
    const existing = frameTimers.get(f.id)
    if (existing) clearTimeout(existing)
    frameTimers.delete(f.id)
    // This caller needs its row on disk even if a later save starts before it returns.
    await writeFrame(f, true)
  }

  function queueFrameRow(f: Frame, immediate = false) {
    markDirty(f.id)
    const existing = frameTimers.get(f.id)
    if (existing) clearTimeout(existing)
    if (immediate) {
      frameTimers.delete(f.id)
      swallow(writeFrame(f))
      return
    }
    frameTimers.set(
      f.id,
      setTimeout(() => {
        frameTimers.delete(f.id)
        swallow(writeFrame(f)) // f is mutated in place by the store, so the ref holds the latest state
      }, FRAME_DEBOUNCE_MS),
    )
  }

  async function writeFrame(f: Frame, mustLand = false) {
    writesInFlight.set(f.id, (writesInFlight.get(f.id) ?? 0) + 1)
    try {
      await writeFrameRow(f, mustLand)
    } catch (error) {
      /* not given up: the frame stays dirty, and the idle sweep writes it again (retryFrameWrite) */
      noteFailedWrite('frames', false)
      throw error
    } finally {
      const left = (writesInFlight.get(f.id) ?? 1) - 1
      if (left > 0) writesInFlight.set(f.id, left)
      else writesInFlight.delete(f.id)
    }
  }

  /** A frame whose latest state is not yet stored: waiting on its debounce,
   *  its write in flight, or its write failed. Its canvas must stay loaded. */
  function frameWritePending(frameId: string): boolean {
    return dirtyFrames.has(frameId)
  }

  /** Write again a dirty frame with nothing scheduled or in flight: one whose
   *  write failed. The idle sweep calls this for the frames that keep their
   *  canvas from being dropped. */
  function retryFrameWrite(f: Frame) {
    if (dirtyFrames.has(f.id) && !frameTimers.has(f.id) && !writesInFlight.has(f.id)) queueFrameRow(f)
  }

  function cancel(frameId: string) {
    dirtyFrames.delete(frameId)
    clearTimeout(frameTimers.get(frameId))
    frameTimers.delete(frameId)
  }

  function saved(frameId: string, generation: symbol | undefined) {
    if (dirtyFrames.get(frameId) === generation) dirtyFrames.delete(frameId)
  }

  function drain(getFrame: (id: string) => Frame | undefined, includeFailed: boolean) {
    const ids = includeFailed ? [...dirtyFrames.keys()] : [...frameTimers.keys()]
    for (const timer of frameTimers.values()) clearTimeout(timer)
    frameTimers.clear()
    return Promise.allSettled(
      ids.map((id) => {
        const frame = getFrame(id)
        return frame ? writeFrame(frame) : Promise.resolve()
      }),
    )
  }

  return {
    saveFrameNow,
    queueFrameRow,
    writeFrame,
    frameWritePending,
    retryFrameWrite,
    // A row may be clean while this save is still replacing its asset refs.
    frameWriteBusy: (id: string) => dirtyFrames.has(id) || writesInFlight.has(id),
    cancel,
    saved,
    drain,
    generation: (id: string) => dirtyFrames.get(id),
    dirtyCount: () => dirtyFrames.size,
    scheduled: () => frameTimers.size > 0,
  }
}
