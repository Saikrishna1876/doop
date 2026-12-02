import { indexOfAscii, lastIndexOfAscii } from '../../shared/asciiSearch.ts'
import * as propagation from '../propagation.ts'
import { afterCommit, atomic } from '../journal.ts'
import { prepareChunk, refuseUnclosedUses } from '../components.ts'
import { type ComponentDef } from '../../shared/components.ts'
import { requestHeightFit, store } from '../store.ts'
import { decodeEscapedHtml, looksEscapedHtml } from '../escapedHtml.ts'
import { advanceInstanceMarks, applyRename } from '../tokenRenames.ts'
import { withCanvasFacesMidStream, withCanvasStyles } from '../canvasFaces.ts'
import { sameStored, storedHtml } from '../frameCompose.ts'
import { withHostedIcons } from '../iconProxy.ts'
import { EMBEDDED_MIN_LENGTH } from '../inlineData.ts'
import { WriteRefusedError } from '../writeRefusal.ts'
import type { Actor, Frame } from '../../shared/types.ts'
import { streams, type StreamState, finishReveal } from './playback.ts'
import { dropKey, broadcast, logActivity, setKey, edit, touch } from './effects.ts'
import { streamIssues, prepareWrite, announceAdopted } from './components.ts'
import { pendingRenames } from './tokens.ts'
import { endAutoTask, autoTask } from './tasks.ts'
import { priorState, noteHtmlChange } from './versions.ts'
import { propagateFromFrameWrite } from './propagation.ts'

/* enough for a data: URI's prefix split across two chunks, and for a block of base64 text sent
   in pieces: a run is refused once it reaches EMBEDDED_MIN_LENGTH (server/inlineData.ts), so one
   still growing at the end of the stream is shorter than that and is held here whole */
const STREAM_TAIL_CHARS = Math.max(256, EMBEDDED_MIN_LENGTH)

// frameId -> state

/** The HTML a frame had before its live stream began, or undefined when none is open. */
export function streamBase(frameId: string): string | undefined {
  return streams.get(frameId)?.base
}

/** The end of the last chunk an open stream received, as the agent wrote it. */
export function streamTail(frameId: string): string | undefined {
  return streams.get(frameId)?.tail
}

/** Make partially-revealed HTML paint sensibly. */
export function healPartialHtml(html: string): string {
  // drop a trailing half-written tag: "<div cla"
  const lastOpen = html.lastIndexOf('<')
  if (lastOpen > html.lastIndexOf('>')) html = html.slice(0, lastOpen)
  // drop an unclosed <script> entirely — never run half-written JS
  const scriptAt = lastIndexOfAscii(html, '<script')
  if (scriptAt !== -1 && indexOfAscii(html, '</script', scriptAt) === -1) html = html.slice(0, scriptAt)
  // close an unclosed <style> so everything after it renders
  const styleAt = lastIndexOfAscii(html, '<style')
  if (styleAt !== -1 && indexOfAscii(html, '</style', styleAt) === -1) html += '</style>'
  return html
}

export function finishStream(frameId: string, logDone: boolean) {
  const s = streams.get(frameId)
  if (!s) return
  dropKey(streams, frameId)
  dropKey(streamIssues, frameId)
  /* background work that waited for this stream (a detach-all) takes its turn now */
  afterCommit(() => propagation.resumeFrame(frameId))
  const current = store.getFrame(frameId)
  if (!current) return
  /* a stream that ends without its done chunk (the agent went idle, or a
     replace cut it off) still gets the faces of the library fonts it uses;
     a finished one already has them, and this is then a no-op */
  let renamed = current.html
  for (const { rename, marks } of pendingRenames.get(frameId) ?? [])
    renamed = advanceInstanceMarks(applyRename(renamed, rename), marks)
  dropKey(pendingRenames, frameId)
  const html = storedHtml(current.canvasId, withCanvasStyles(current.canvasId, renamed))
  /* compare the HTML, not the objects: updateFrame edits the frame in place */
  const htmlChanged = !sameStored(current.canvasId, html, current.html)
  const frame = htmlChanged ? store.updateFrame(frameId, { html }, s.actor.name)! : current
  if (!htmlChanged) requestHeightFit(frame)
  /* the store keeps what arrived; viewers get it healed, like every chunk,
     so a script cut off mid-way never runs in their frames */
  if (htmlChanged)
    broadcast(frame.canvasId, {
      type: 'frame:updated',
      frame: { ...frame, html: healPartialHtml(frame.html) },
      actor: s.actor,
    })
  broadcast(frame.canvasId, { type: 'frame:streaming', frameId, active: false, actor: s.actor })
  if (logDone) logActivity(frame.canvasId, s.actor, `finished designing “${frame.name}”`, frameId)
  endAutoTask(frame.canvasId, s.actor)
}

/** Settle an idle stream: its frame's whole-document pass (a component change skipped while
 *  it streamed, the stylesheets, a main written in it) and its close, as one piece of work,
 *  so a refusal part of the way leaves the frame, its components and the room as they were.
 *  Only the stream that was found idle: one that has received a chunk since, or been begun
 *  again, is left open (false). */
export function settleStream(frameId: string, lastActivity: number): boolean {
  const s = streams.get(frameId)
  if (!s || s.lastActivity !== lastActivity) return false
  settleIdleStream(frameId, s)
  return true
}

/** Close a stream without settling it: what a stream whose settling was refused gets, so it
 *  does not stay open. The frame's next write settles it. Only the stream that was found idle,
 *  as `settleStream`. */
export function closeStream(frameId: string, lastActivity: number): boolean {
  const s = streams.get(frameId)
  if (!s || s.lastActivity !== lastActivity) return false
  finishStream(frameId, false)
  return true
}

/** The settling pass of a stream nobody closed, and its close: one operation, so a refusal
 *  part of the way leaves the frame, its components and the room as they were. */
function settleIdleStream(frameId: string, s: StreamState) {
  const before = store.getFrame(frameId)
  const prepared = before ? prepareWrite(before.canvasId, before.id, before.html, before.html, s.actor.name) : undefined
  if (before && prepared && !sameStored(before.canvasId, prepared.html, before.html)) {
    const prior = priorState(before)
    const frame = store.updateFrame(frameId, { html: prepared.html }, s.actor.name)!
    noteHtmlChange(prior, s.actor, 'continue')
    /* viewers get it healed, like every chunk, so a script cut off mid-way never runs */
    broadcast(frame.canvasId, {
      type: 'frame:updated',
      frame: { ...frame, html: healPartialHtml(frame.html) },
      actor: s.actor,
    })
  }
  finishStream(frameId, false)
  if (before && prepared?.changed.length) propagateFromFrameWrite(before.canvasId, prepared.changed, s.actor, frameId)
}

export function appendFrameHtml(
  frameId: string,
  chunk: string,
  actor: Actor,
  opts: { start?: boolean; done?: boolean } = {},
): Frame | undefined {
  try {
    return appendChunk(frameId, chunk, actor, opts)
  } catch (error) {
    /* a last chunk refused for a <doop-use> it leaves open: the stream stays open for it to come
       again, and that counts as the agent at work, so the idle sweep does not settle the stream
       meanwhile. Set past the chunk's undo, and not journaled, so the refusal's undo keeps it */
    const stream = error instanceof WriteRefusedError ? streams.get(frameId) : undefined
    if (stream) stream.lastActivity = Date.now()
    throw error
  }
}

const appendChunk = atomic(function appendChunk(
  frameId: string,
  chunk: string,
  actor: Actor,
  opts: { start?: boolean; done?: boolean },
): Frame | undefined {
  const before = store.getFrame(frameId)
  if (!before) return undefined

  const starting = opts.start || !streams.has(frameId)
  /* read now: the store updates `before` in place below */
  const base = before.html
  /* an agent that escapes its opening chunk escapes the whole stream, so latch
     the verdict there: a chunk mid-design can hold a legitimate `&lt;` (a code
     sample) and must never be sniffed on its own */
  const escaped = starting ? looksEscapedHtml(chunk) : (streams.get(frameId)?.escaped ?? false)
  const piece = escaped ? decodeEscapedHtml(chunk) : chunk
  const canvas = store.getCanvas(before.canvasId)
  /* the chunk's own pass can take up a library component, and the last chunk's whole-frame
     pass below can still be refused (the work budget): the write boundary undoes it then */
  const chunked = canvas
    ? prepareChunk(canvas, piece, opts.start ? '' : before.html, actor.name)
    : { html: piece, issues: [], adopted: [] }
  /* a tag left open in an override is whole already: no later chunk closes it, and waiting for the
     done chunk would leave this one saved, so the chunk is refused now */
  if (actor.kind === 'agent') refuseUnclosedUses(chunked.issues.filter((issue) => issue.inOverride))
  const expanded = chunked.html
  const carried = [...(starting ? [] : (streamIssues.get(frameId) ?? [])), ...chunked.issues]
  /* the last chunk settles the whole document: a <doop-use> split across
     chunks, the component stylesheets, a main written in the stream, the
     faces of the library fonts it names. Until then each chunk gets the
     canvas's tokens and fonts, so a mid-stream screenshot shows them. A
     token renamed mid-stream waits for the stream to close (pendingRenames):
     until then the block stays as written, under the names the frame uses. */
  const joined = opts.start ? expanded : before.html + expanded
  const prepared = opts.done
    ? prepareWrite(before.canvasId, before.id, joined, before.html, actor.name, {
        carried,
        refuseUnclosed: actor.kind === 'agent',
      })
    : {
        html: pendingRenames.has(frameId)
          ? joined
          : storedHtml(before.canvasId, withCanvasFacesMidStream(before.canvasId, joined)),
        changed: [] as ComponentDef[],
      }
  const html = prepared.html
  if (opts.done) dropKey(streamIssues, frameId)
  else setKey(streamIssues, frameId, carried)
  const prior = priorState(before)
  const frame = store.updateFrame(frameId, { html }, actor.name)!
  /* the opening chunk replaces the design; every later one extends this burst */
  noteHtmlChange(prior, actor, starting ? 'replace' : 'continue')
  announceAdopted(before.canvasId, chunked.adopted, actor, true)

  if (starting) {
    finishReveal(frameId) /* a live stream overrides any one-shot playback in flight */
    setKey(streams, frameId, { actor, escaped, lastActivity: Date.now(), base, tail: '' })
    broadcast(frame.canvasId, { type: 'frame:streaming', frameId, active: true, actor })
    logActivity(frame.canvasId, actor, `is designing “${frame.name}” live…`, frameId)
    autoTask(frame.canvasId, actor, `Designing “${frame.name}”`, frameId)
  }
  const s = edit(streams.get(frameId)!)
  s.lastActivity = Date.now()
  s.escaped = escaped
  s.tail = (s.tail + piece).slice(-STREAM_TAIL_CHARS)

  /* the chunk renders the moment it arrives — viewers see the agent's real progress */
  broadcast(frame.canvasId, {
    type: 'frame:updated',
    /* hotlinks too: a stream's top may not have settled yet, and a pending rename skips the faces */
    frame: opts.done ? frame : { ...frame, html: withHostedIcons(healPartialHtml(frame.html)) },
    actor,
  })
  if (opts.done) {
    finishStream(frameId, true)
    if (prepared.changed.length) propagateFromFrameWrite(frame.canvasId, prepared.changed, actor, frameId)
  }

  touch(frame.canvasId, actor, frameId)
  return frame
})
