import { repairEscapedHtml } from '../shared/escapedHtml.ts'
import { frameForms, matchFrameEdit, withCanvasSupplies } from '../shared/frameCommands.ts'
import { contextFor, prepareFrameDocument } from '../shared/framePipeline.ts'
import { WriteRefusedError } from '../shared/writeRefusal.ts'
import { inFrameSnapshot, type RenderInput } from './propagationRender.ts'
import { workerOperation } from './workerOperation.ts'

type EditInput = RenderInput & {
  html: string
  change: { incoming: string } | { find: string; replace: string; agent: boolean }
}

export default function editFrame(input: EditInput) {
  const { canvasId, frameId, html, defs, supplies, change, by } = input
  return workerOperation('edit frame HTML', canvasId, () =>
    inFrameSnapshot(input, (snapshot, saved) => {
      let incoming: string
      if ('incoming' in change) {
        incoming = change.incoming
      } else {
        const forms = frameForms(html, { components: defs, ...supplies }, contextFor(snapshot))
        const edit = matchFrameEdit(forms, change.find, change.replace, defs)
        if (!edit.ok) return edit
        incoming = edit.html
      }
      let icons: string | undefined
      try {
        const prepared = prepareFrameDocument(
          snapshot,
          frameId,
          repairEscapedHtml(incoming),
          by,
          html,
          (composed) => {
            const finished = withCanvasSupplies(composed, supplies)
            if (finished.includes('/icons/iconify/')) icons = finished
            return finished
          },
          { refuseUnclosed: 'agent' in change && change.agent },
        )
        return { ok: true, prepared, saved, icons } as const
      } catch (error) {
        if (error instanceof WriteRefusedError) return { ok: false, refused: error.message } as const
        throw error
      }
    }),
  )
}
