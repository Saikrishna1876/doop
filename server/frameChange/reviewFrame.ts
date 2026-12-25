import type { ComponentDef } from '../../shared/components.ts'
import { compactDocument } from '../../shared/componentEngine.ts'
import { sourceOf } from '../../shared/frameCompose.ts'
import { contextFor } from '../../shared/framePipeline.ts'
import type { Frame } from '../../shared/types.ts'
import { env } from '../env.ts'
import type { FrameDocument } from '../frameSnapshot.ts'
import { inFrameSnapshot } from '../propagationRender.ts'
import { frameReuseNotes, type ReviewedCanvas } from '../reuseNotes.ts'
import { documentOf } from '../workerDocument.ts'
import { workerOperation } from '../workerOperation.ts'

export interface ReviewInput {
  canvas: ReviewedCanvas & { components: ComponentDef[] }
  frame: Pick<Frame, 'id' | 'name' | 'demo' | 'pageId'>
  document: FrameDocument
  /** the document its writer sent, to tell whether the frame reads back as that */
  sent?: string
}

/** What the writer of a whole document hears of it: what it should have reused, and whether an agent now reads the
 *  frame as it was sent. */
export function reviewFrame({ canvas, frame, document, sent }: ReviewInput) {
  return workerOperation('review frame', canvas.id, () => {
    const html = documentOf(canvas.id, document)
    const notes = frameReuseNotes(canvas, { ...frame, html })
    return { notes, asSent: sent !== undefined && sent === asAgentsRead(canvas, html) }
  })
}

/** As `compactFrameHtml` (server/componentActions.ts) has it. */
function asAgentsRead({ id: canvasId, components: defs }: ReviewInput['canvas'], html: string) {
  const supplies = { tokens: [], themes: [], fonts: [], iconOrigin: env.BETTER_AUTH_URL }
  return inFrameSnapshot({ canvasId, defs, supplies }, (snapshot) =>
    sourceOf(compactDocument(html, contextFor(snapshot)), defs),
  )
}
