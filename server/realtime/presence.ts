import { colorFor } from '../../shared/types.ts'
import { agentKeyOf } from '../../shared/agentIdentity.ts'
import type { Actor } from '../../shared/types.ts'
import { type AgentPresence } from './pages.ts'
import { broadcast } from './delivery.ts'

export const agentPresences = new Map<string, Map<string, AgentPresence>>()

// canvasId -> agent identity -> presence

export function agentTouch(
  canvasId: string,
  agent: Pick<Actor, 'name' | 'owner' | 'brand' | 'agentKey'>,
  frameId?: string | null,
  status?: string | null,
) {
  const owner = agent.owner
  /* one presence per agent identity (shared/agentIdentity.ts), not per name:
     two agents both called "Claude" are two faces */
  const key = agentKeyOf(agent)
  let byKey = agentPresences.get(canvasId)
  if (!byKey) agentPresences.set(canvasId, (byKey = new Map()))
  let p = byKey.get(key)
  const isNew = !p
  if (!p) {
    p = {
      clientId: `agent:${key}`,
      name: agent.name,
      color: colorFor(agent.name),
      kind: 'agent',
      owner,
      brand: agent.brand,
      ...(agent.agentKey ? { agentKey: agent.agentKey } : {}),
      lastSeen: Date.now(),
      activeFrameId: frameId ?? null,
    }
    byKey.set(key, p)
  }
  p.lastSeen = Date.now()
  if (owner && !p.owner) p.owner = owner
  /* a presence first seen through a task update has no client to read; the
     next tool call brings one, and viewers get the presence again */
  const learnedBrand = !isNew && !!agent.brand && p.brand !== agent.brand
  if (learnedBrand) p.brand = agent.brand
  if (frameId !== undefined) p.activeFrameId = frameId
  let statusChanged = false
  if (status !== undefined) {
    const next = status?.trim() || undefined
    if (p.status !== next) {
      p.status = next
      statusChanged = true
    }
  }
  if (isNew || learnedBrand) {
    broadcast(canvasId, { type: 'presence:join', presence: p })
  } else {
    if (frameId !== undefined) {
      broadcast(canvasId, { type: 'editing', clientId: p.clientId, frameId: p.activeFrameId ?? null })
    }
    if (statusChanged) {
      broadcast(canvasId, { type: 'status', clientId: p.clientId, status: p.status ?? null })
    }
  }
}
