import type { ConversionBackup } from './componentMaintenanceTypes.ts'
import { createHash } from 'node:crypto'
import type { ComponentDef } from './components.ts'
import { planComponentConversion } from './componentConversion.ts'

type Owner = 'server' | 'actor'
type Row = { canvasId: string; id: string; html: string; updatedAt: number }
const hash = (text: string) => createHash('sha256').update(text, 'utf16le').digest('hex')

// Both owners advance the component revision when they change its content.
// Also bind the exact template, name and status, including missing targets.
function stamp(defs: readonly ComponentDef[]) {
  return hash(
    JSON.stringify(
      defs
        .map((def) =>
          JSON.stringify([
            def.id,
            def.name,
            def.rev,
            def.renderRev ?? def.rev,
            def.status ?? 'active',
            hash(def.template),
          ]),
        )
        .sort(),
    ),
  )
}

function checksum(item: Omit<ConversionBackup, 'checksum'>) {
  return hash(
    JSON.stringify([
      item.format,
      item.owner,
      item.canvasId,
      item.frameId,
      item.version,
      item.convertedVersion,
      item.definitions,
      item.converted,
      item.original,
    ]),
  )
}

export function validBackup(item: ConversionBackup) {
  return (
    !!item &&
    item.format === 1 &&
    (item.owner === 'server' || item.owner === 'actor') &&
    typeof item.canvasId === 'string' &&
    !!item.canvasId &&
    typeof item.frameId === 'string' &&
    !!item.frameId &&
    typeof item.original === 'string' &&
    Number.isSafeInteger(item.version) &&
    item.version >= 0 &&
    Number.isSafeInteger(item.convertedVersion) &&
    item.convertedVersion > item.version &&
    Number.isSafeInteger(item.convertedVersion + 1) &&
    item.checksum === checksum(item)
  )
}

/** Only a proven conversion can produce a backup. The time is fixed when
 * the backup is made, before writing. A crash cannot lose its postcondition. */
export function auditFrame(owner: Owner, row: Row, defs: readonly ComponentDef[], now = Date.now()) {
  const plan = planComponentConversion(row.id, row.html, defs)
  if (plan.kind === 'repair') return { kind: plan.kind, reason: plan.reason } as const
  if (plan.kind === 'unchanged') return { kind: plan.kind } as const
  const fields = {
    format: 1 as const,
    owner,
    canvasId: row.canvasId,
    frameId: row.id,
    version: row.updatedAt,
    convertedVersion: Math.max(now, row.updatedAt + 1),
    original: row.html,
    definitions: stamp(defs),
    converted: hash(plan.source),
  }
  const backup = { ...fields, checksum: checksum(fields) }
  if (!validBackup(backup)) return { kind: 'repair', reason: 'invalid-version' } as const
  return { kind: 'convert', backup, remapped: plan.remapped, detached: plan.detached } as const
}

/** Inside the owner's transaction. The maintenance caller never chooses the
 * replacement HTML. Recompute it even for rollback, and require both source
 * and version for retry detection. Old versions never become current again. */
export function checkConversion(
  owner: Owner,
  row: Row,
  defs: readonly ComponentDef[],
  backup: ConversionBackup,
  action: 'apply' | 'restore',
) {
  if (
    !validBackup(backup) ||
    backup.owner !== owner ||
    backup.canvasId !== row.canvasId ||
    backup.frameId !== row.id ||
    (action !== 'apply' && action !== 'restore')
  )
    return 'invalid'
  if (backup.definitions !== stamp(defs)) return 'conflict'
  const plan = planComponentConversion(row.id, backup.original, defs)
  if (plan.kind !== 'convert' || hash(plan.source) !== backup.converted) return 'conflict'
  const converted = row.updatedAt === backup.convertedVersion && row.html === plan.source
  if (action === 'apply') {
    if (converted) return 'already-applied'
    if (row.updatedAt !== backup.version || row.html !== backup.original) return 'conflict'
    return { html: plan.source, updatedAt: backup.convertedVersion }
  }
  if (row.updatedAt === backup.convertedVersion + 1 && row.html === backup.original) return 'already-restored'
  if (!converted) return 'conflict'
  return { html: backup.original, updatedAt: backup.convertedVersion + 1 }
}
