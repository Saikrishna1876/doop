import { wireComponent, type ComponentDef } from '../../shared/components.ts'
import { store } from '../store.ts'
import { teamOfCanvas } from '../customAgents.ts'
import { frameStatusesOf } from '../workspaces.ts'
import type { Actor, Canvas } from '../../shared/types.ts'
import { logActivity, touch, broadcast, openRooms } from './effects.ts'

export function logComponent(canvasId: string, actor: Actor, line: string) {
  logActivity(canvasId, actor, line)
  touch(canvasId, actor)
}

export function broadcastComponent(canvasId: string, component: ComponentDef, actor: Actor) {
  broadcast(canvasId, { type: 'component', id: component.id, component: wireComponent(component), actor })
}

/** A library published or withdrew something: every open canvas of its workspace hears,
 *  the library canvas included (its own panel shows what is still unpublished). A canvas
 *  nobody has open reads its libraries when it is opened. */
export function broadcastLibrary(library: Pick<Canvas, 'id' | 'workspaceId'>, actor: Actor) {
  for (const canvasId of openRooms()) {
    const hears =
      canvasId === library.id ||
      (!!library.workspaceId && store.getCanvas(canvasId)?.workspaceId === library.workspaceId)
    if (hears) broadcast(canvasId, { type: 'library', actor })
  }
}

/** A workspace changed its frame statuses: every canvas in it gets the list. */
export function broadcastFrameStatuses(workspaceId: string) {
  const statuses = frameStatusesOf(workspaceId)
  for (const canvasId of openRooms()) {
    if (store.getCanvas(canvasId)?.workspaceId === workspaceId)
      broadcast(canvasId, { type: 'frame-statuses', statuses })
  }
}

/** A workspace's (or a person's own) custom agents changed: every open canvas
 *  that takes its agents from there gets the new list, so its mention picker
 *  and its automation steps offer what the team now has. */
export function broadcastCustomAgents(scope: { workspaceId: string } | { ownerId: string }) {
  for (const canvasId of openRooms()) {
    const canvas = store.getCanvas(canvasId)
    if (!canvas) continue
    const hears =
      'workspaceId' in scope
        ? canvas.workspaceId === scope.workspaceId
        : !canvas.workspaceId && canvas.ownerId === scope.ownerId
    if (hears) broadcast(canvas.id, { type: 'team', team: teamOfCanvas(canvas) })
  }
}
