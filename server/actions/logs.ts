import type { AgentTask, DesignDecision, MemoryProposal, TaskFeedback } from '../../shared/types.ts'
import { taskLog, tasksUsed, feedbackLog } from './taskLog.ts'
import { decisionLog, proposalLog } from './memory.ts'

/** Fill the log maps from the database at boot. Tasks and feedback are not among them: each
 *  canvas's are read when it opens (`loadTasks`); given here, they are those canvases' whole
 *  logs (a test's fixture). */
export function hydrateLogs(data: {
  tasks?: Map<string, AgentTask[]>
  feedback?: Map<string, TaskFeedback[]>
  decisions: Map<string, DesignDecision[]>
  proposals: Map<string, MemoryProposal[]>
}) {
  const now = Date.now()
  for (const [canvasId, list] of data.tasks ?? []) {
    taskLog.set(canvasId, list)
    tasksUsed.set(canvasId, now)
  }
  for (const [canvasId, list] of data.feedback ?? []) {
    feedbackLog.set(canvasId, list)
    tasksUsed.set(canvasId, now)
  }
  for (const [canvasId, list] of data.decisions) decisionLog.set(canvasId, list)
  for (const [canvasId, list] of data.proposals) proposalLog.set(canvasId, list)
}
