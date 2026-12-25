import type { WorkerReply } from '../workerOperation.ts'
import { editFrame } from './editFrame.ts'
import { reviewFrame } from './reviewFrame.ts'

/** The heavy work on frame HTML: plain functions of their input, run on a worker (run.ts). A new kind of work is
 *  a function here, not a worker file of its own. */
export const jobs = { editFrame, reviewFrame } satisfies Record<string, (input: never) => WorkerReply<unknown>>

type Jobs = typeof jobs
export type JobName = keyof Jobs
export type JobInput<Name extends JobName> = Parameters<Jobs[Name]>[0]
/** What a job that ran to its end answers. */
export type JobOutput<Name extends JobName> = Extract<ReturnType<Jobs[Name]>, { ok: true }>['output']
