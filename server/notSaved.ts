import { awaited } from './db/writes/lifecycle.ts'
import { reportError } from './errorReports.ts'

/** A change Postgres did not store: nothing changed, and whoever asked for it hears so, a person as a
 *  503 (`notSaved` in server/middleware/errors.ts), an agent as its tool call's error. */
export class NotSaved extends Error {
  /** names the refusal in the 503 */
  readonly code: string = 'not_saved'

  constructor(cause: unknown) {
    super("Couldn't save that change. Try again.", { cause })
    this.name = 'NotSaved'
  }
}

/** Store a change before anything answers or hears of it: resolves once Postgres has it, rejects
 *  with `NotSaved` when it does not. The caller changes memory and tells the room after. `where`
 *  names the write in the error report; `Refusal` is a `NotSaved` with a code of its own. */
export async function mustSave<T>(where: string, write: PromiseLike<T>, Refusal = NotSaved): Promise<T> {
  try {
    return await awaited(Promise.resolve(write))
  } catch (error) {
    reportError(error, { where })
    throw new Refusal(error)
  }
}
