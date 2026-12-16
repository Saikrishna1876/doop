import { useEffect, useState } from 'react'
import { isActiveAgent } from '../components/PeerAvatars'
import { api } from '../lib/api'
import type { CanvasTab } from '../lib/desktop'
import { useStore } from '../lib/store'

/** Only the selected canvas has a live room. Check the other tabs together
 *  without joining their rooms or showing the user as present there. */
export function useWorkingTabs(tabs: CanvasTab[], activeId: string | null) {
  const activeWorking = useStore(
    (s) => s.canvas?.id === activeId && s.connected && Object.values(s.presences).some(isActiveAgent),
  )
  const [working, setWorking] = useState<string[]>([])

  useEffect(() => {
    const ids = tabs.map((tab) => tab.id).filter((id) => id !== activeId)
    if (!ids.length) return
    let disposed = false
    let pending = false
    async function refresh() {
      if (document.hidden || pending) return
      pending = true
      try {
        const result = await api.workingCanvases(ids)
        if (!disposed)
          setWorking((previous) =>
            previous.length === result.length && previous.every((id, i) => id === result[i]) ? previous : result,
          )
      } catch {
        if (!disposed) setWorking((previous) => (previous.length ? [] : previous))
      } finally {
        pending = false
      }
    }
    void refresh()
    const timer = window.setInterval(refresh, 5000)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      disposed = true
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [tabs, activeId])

  return (id: string) => (id === activeId ? activeWorking : working.includes(id))
}
