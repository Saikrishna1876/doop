import type { Actor } from '../../shared/types.ts'
import { frameThread } from '../frameThread.ts'
import type { FrameTurn } from '../propagation.ts'
import type { WorkerReply } from '../workerOperation.ts'
import type { JobInput, JobName, JobOutput } from './jobs.ts'

/** Who waits for the answer: a person's editor, or anyone else. Each has a thread of its own, so a burst of agent
 *  saves never holds up someone typing. */
export type Lane = 'editor' | 'agent'

export const laneOf = (actor: Actor): Lane => (actor.kind === 'user' ? 'editor' : 'agent')

const thread = () =>
  frameThread<{ job: JobName; input: unknown }, WorkerReply<unknown>>(new URL('./worker.ts', import.meta.url))
const lanes: Record<Lane, ReturnType<typeof thread>> = { editor: thread(), agent: thread() }

export function runJob<Name extends JobName>(job: Name, input: JobInput<Name>, lane: Lane, turn?: FrameTurn) {
  return lanes[lane]({ job, input }, turn) as Promise<WorkerReply<JobOutput<Name>>>
}
