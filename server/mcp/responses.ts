import { agentKeyOf, isAgentsTask } from '../../shared/agentIdentity.ts'
import { store } from '../store.ts'
import { type FittedFrame, fitNotes } from '../frameFit.ts'
import * as actions from '../actions.ts'
import { renderedHeight } from '../renderLimits.ts'
import { ESCAPED_HTML_NOTE, looksEscapedHtml } from '../escapedHtml.ts'
import { previewOf, type CanvasPreview } from '../chatgptApp.ts'
import { componentWriteNotes } from '../componentTools.ts'
import type { Actor, Frame } from '../../shared/types.ts'

export function text(data: unknown) {
  return { content: [{ type: 'text' as const, text: typeof data === 'string' ? data : JSON.stringify(data, null, 2) }] }
}

/** Result payload plus a workflow nudge the agent reads at its decision point. */
export function textWithNudge(data: unknown, nudge: string) {
  return {
    content: [
      { type: 'text' as const, text: JSON.stringify(data, null, 2) },
      { type: 'text' as const, text: nudge },
    ],
  }
}

export const REVIEW_NUDGE =
  'You have not seen this design yet. Call get_frame_screenshot on it now, judge it against the review checkpoints (fit, spacing, hierarchy, contrast, alignment, realism), and fix any issues before moving on.'

/** Reaches agents whose session predates set_status (or who skipped the guide). */
export type ToolContent = { content: { type: 'text' | 'image'; [k: string]: unknown }[] }

export async function appendStatusNudge<T extends ToolContent>(result: T, canvasId: string, actor?: Actor): Promise<T> {
  if (!actor) return result
  if (await actions.hasAnnouncedTask(canvasId, actor)) return result
  result.content.push({
    type: 'text' as const,
    text: 'You have not announced what you are working on. Call set_status with a one-line, present-tense summary (e.g. "Designing a pricing page, dark editorial style") — it shows live next to your name and builds your task history in the panel. Update it when your focus shifts; clear it with "" when done.',
  })
  return result
}

/** Tells an agent its markup arrived escaped — actions.ts already decoded it. */
export function withEscapeNote<T extends { content: { type: 'text' | 'image'; [k: string]: unknown }[] }>(
  result: T,
  sent: string,
): T {
  if (looksEscapedHtml(sent)) result.content.push({ type: 'text' as const, text: ESCAPED_HTML_NOTE })
  return result
}

/** What a frame write could not do with components. */
export function withComponentNotes<T extends ToolContent>(result: T, frame: Frame, options?: { review?: boolean }): T {
  return withNotesFirst(result, componentWriteNotes(frame, options))
}

/** What fit_to_content did, right after the result's data: it says what the frame's size now is. */
export function withFitNote<T extends ToolContent>(result: T, fit: FittedFrame | undefined): T {
  return withNotesFirst(result, fitNotes(fit))
}

/** Notes right after the result's data, ahead of the generic nudges: they name the call to make. */
export function withNotesFirst<T extends ToolContent>(result: T, notes: string[]): T {
  result.content.splice(1, 0, ...notes.map((note) => ({ type: 'text' as const, text: note })))
  return result
}

/** A PDF returned inline as base64; beyond this, export fewer frames. */
export const MAX_MCP_PDF_BYTES = 15_000_000

/** Tells the agent a very tall frame's screenshot stops short of its bottom. */
export function croppedNote(frame: Frame, scale: number): string {
  const height = renderedHeight(frame, scale)
  return height < Math.round(frame.height) ? ` — cropped to the top ${height}px (pixel budget)` : ''
}

export function err(message: string) {
  return { content: [{ type: 'text' as const, text: `Error: ${message}` }], isError: true }
}

/** Reaches agents that start designing without having read the canvas's style guides. */
export function withGuidelinesNudge<T extends { content: { type: 'text' | 'image'; [k: string]: unknown }[] }>(
  result: T,
  canvasId: string,
  actor?: Actor,
): T {
  if (!actor) return result
  const docs = store.getGuidelines(canvasId)
  if (docs.length === 0 || actions.hasSeenGuidelines(canvasId, agentKeyOf(actor))) return result
  result.content.push({
    type: 'text' as const,
    text: `This canvas has style guides you have not read: ${docs.map((d) => d.name).join(', ')}. Call get_guidelines({ canvas_id, name }) for each relevant one NOW and make your design follow them.`,
  })
  return result
}

/** Whose work a task is, as the agent reading about it should hear it: its
 *  own, another agent's, or another agent going by its own name (two
 *  people's agents may both be "Claude"). */
export function whoseWork(task: { agentName: string; agentKey?: string }, actor: Actor): string {
  if (isAgentsTask(task, actor)) return 'your'
  if (task.agentName === actor.name) return `another ${task.agentName}’s`
  return `${task.agentName}’s`
}

/** Attaches the data behind the ChatGPT preview card (server/chatgptApp.ts):
 *  the frames a tool touched, as `structuredContent`. Only for a client that
 *  embeds the card: the card's data is not the tool's answer, and a client
 *  that reads `structuredContent` in place of `content` (Claude Code,
 *  opencode, Codex) would see nothing else, no pages, positions, notes or
 *  HUMAN FEEDBACK (#526). */
export function attachPreview<T extends { content: unknown[] }>(
  result: T,
  canvasId: string,
  frames: Frame[],
): T & { structuredContent: CanvasPreview } {
  const canvas = store.getCanvas(canvasId)
  return { ...result, structuredContent: previewOf({ id: canvasId, name: canvas?.name ?? '' }, frames) }
}
