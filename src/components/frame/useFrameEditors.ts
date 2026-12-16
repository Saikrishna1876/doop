import { useShallow } from 'zustand/react/shallow'
import type { Presence } from '../../../shared/types'
import { getIdentity } from '../../lib/identity'
import { useStore, type State } from '../../lib/store'

const empty: Presence[] = []
const editorsByRoster = new WeakMap<State['presences'], Map<string, Presence[]>>()

/* Index each immutable roster once for the whole canvas. Peers unchanged by
   an incremental update keep their object identity, so shallow comparison
   also keeps the list stable on frames that already have editors. */
function editorsFor(roster: State['presences'], frameId: string) {
  let byFrame = editorsByRoster.get(roster)
  if (!byFrame) {
    byFrame = new Map<string, Presence[]>()
    const me = getIdentity().clientId
    for (const peer of Object.values(roster)) {
      const id = peer.activeFrameId
      if (!id || peer.clientId === me) continue
      const editors = byFrame.get(id)
      if (editors) editors.push(peer)
      else byFrame.set(id, [peer])
    }
    editorsByRoster.set(roster, byFrame)
  }
  return byFrame.get(frameId) ?? empty
}

export function useFrameEditors(frameId: string) {
  return useStore(useShallow((state: State) => editorsFor(state.presences, frameId)))
}
