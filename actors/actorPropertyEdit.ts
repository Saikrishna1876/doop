import { propertyRequest, type PropertyPatch } from '../shared/componentPropertyCommand.ts'
import type { ParseBudget } from '../shared/parseBudget.ts'
import type { SourceHtml } from '../shared/frameHtml.ts'
import {
  consumePropertyInverse,
  frameFields,
  hasPendingPropertyVersion,
  streamRow,
  propertyReceipt,
  rememberPropertyEdit,
  storedFrame,
  type SqlDatabase,
} from './actor-db/rows.ts'
import { ActorDefinitions } from './actorDefinitions.ts'

/** Call from the authorized actor, on the same SQLite connection for both
 * browser and HTTP. All effects of the write belong inside this transaction. */
export async function commitActorPropertyEdit(
  db: SqlDatabase & { transaction: <T>(work: () => Promise<T>) => Promise<T> },
  canvasId: string,
  principal: string,
  input: unknown,
  write: (patch: PropertyPatch) => Promise<number>,
  scope?: { frameId: string; budget: ParseBudget },
) {
  const request = propertyRequest('actor', canvasId, principal, input)
  if (request.kind !== 'request') return request
  if (scope && request.frameId !== scope.frameId) return { kind: 'conflict' } as const
  const expired = new Error('Property request expired during commit')
  try {
    return await db.transaction(async () => {
      const repeat = request.check(propertyReceipt(db, request.requestId))
      if (repeat) return repeat
      const { frameId, targetRequestId } = request
      if (hasPendingPropertyVersion(db, frameId) || streamRow(db, frameId)) return { kind: 'pending' } as const
      const prior = targetRequestId ? propertyReceipt(db, targetRequestId) : undefined
      const frame = storedFrame(db, frameId)
      if (!frame || frameFields(db, frameId)?.canvasId !== canvasId) return { kind: 'conflict' } as const
      const prepare = () =>
        request.prepare(
          {
            canvasId,
            frameId,
            version: frame.updatedAt,
            source: frame.html as SourceHtml,
            components: new ActorDefinitions(db).read(),
          },
          prior,
        )
      const patch = scope ? scope.budget.run(prepare) : prepare()
      if (patch.kind === 'invalid' || patch.kind === 'unsupported' || patch.kind === 'conflict') return patch
      if (targetRequestId && (!prior?.inverse || !consumePropertyInverse(db, targetRequestId, prior.inverse)))
        return { kind: 'conflict' } as const
      const version = patch.kind === 'ready' ? await write(patch) : patch.baseVersion
      const receipt = request.receipt(patch, version)
      const stored = storedFrame(db, frameId)
      // A no-op records its receipt but must leave the original representation intact.
      if (stored?.updatedAt !== version || stored.html !== (receipt.changed ? patch.source : frame.html))
        throw new Error('Property edit was not stored')
      if (request.check()) throw expired
      rememberPropertyEdit(db, receipt)
      return { kind: 'committed', version, changed: receipt.changed } as const
    })
  } catch (error) {
    if (error !== expired) throw error
    return { kind: 'conflict' } as const
  }
}
