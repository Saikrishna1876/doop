import { beginOperation, endOperation, withinOperation, WorkBudgetError, type BudgetReason } from './workBudget.ts'

export type WorkerReply<T> = { parsedBytes: number; parseMs: number } & (
  | { ok: true; output: T }
  | { ok: false; reason?: BudgetReason; message: string }
)

export function workerOperation<T>(name: string, canvasId: string, render: () => T): WorkerReply<T> {
  const op = beginOperation(name, canvasId)
  try {
    const output = withinOperation(op, render)
    return { ok: true, output, parsedBytes: op.parsedBytes, parseMs: op.parseMs }
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof WorkBudgetError ? error.reason : undefined,
      message: error instanceof Error ? error.message : String(error),
      parsedBytes: op.parsedBytes,
      parseMs: op.parseMs,
    }
  } finally {
    endOperation(op)
  }
}
