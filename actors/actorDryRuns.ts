import { ComponentError, isComponentCommand, runComponentCommand } from '../shared/componentCommands.ts'
import type { ComponentCommand, ComponentOutcome } from '../shared/componentCommands.ts'
import { withIdStream } from '../shared/elementId.ts'
import { RENDERED_ANSWER_CHARS } from '../shared/frameWake.ts'
import { AttachedLibrary, isLibraryCommand, runLibraryCommand } from '../shared/libraryCommands.ts'
import type { LibraryCommand, LibraryOutcome } from '../shared/libraryCommands.ts'
import { runTokenCommand, type TokenCommandOutcome } from '../shared/tokenCommands.ts'
import type { SqlDatabase } from './actor-db/rows.ts'
import type {
  DryRunAnswer,
  DryRunCommand,
  DryRunCommandIds,
  DryRunComponentCommand,
  DryRunComponentResult,
  DryRunComponentsAnswer,
  DryRunLibraryCommand,
  DryRunLibraryFields,
  DryRunSettings,
  DryRunTokenAnswer,
  DryRunTokenCommand,
  Json,
} from './actor.ts'
import type { LibraryFields } from './actorCommandStore.ts'
import { ActorTokenStore } from './actorTokenStore.ts'
import type { ActorUsage } from './actorUsage.ts'
import { ActorComponentStore } from './actorComponentStore.ts'
import type { WriteStoreOptions } from './actorWriteStore.ts'

/**
 * The token, component and library commands in a canvas actor's dry run (actors/actor.ts
 * `CanvasActor.dryRun`): each run over the actor's rows and answered as the dry run answers it.
 * A module of its own so tests run the actor's code in process; the types it takes and answers are declared in
 * actors/actor.ts, as an actor operation's must be.
 */

export function isDryTokenCommand(command: DryRunCommand): command is DryRunTokenCommand {
  return command.type === 'create-tokens' || command.type === 'set-tokens' || command.type === 'set-token-themes'
}

/** A token command run over the actor's rows, answered as the dry run answers it. */
export function dryTokenRun(
  db: SqlDatabase,
  canvasId: string,
  revision: number,
  command: DryRunTokenCommand,
  settings: DryRunSettings,
  options: WriteStoreOptions,
): DryRunAnswer {
  const store = new ActorTokenStore(db, canvasId, settings, options)
  return tokenAnswer(revision, runTokenCommand(store, command), store)
}

function tokenAnswer(revision: number, outcome: TokenCommandOutcome, store: ActorTokenStore): DryRunAnswer {
  if (!outcome.ok) return { ok: false, revision, refusal: { kind: 'themes', message: outcome.themes } }
  const whole: DryRunTokenAnswer = {
    ok: true,
    kind: 'tokens',
    revision,
    ...(outcome.type === 'set-token-themes' ? {} : { results: outcome.results }),
    themes: [...store.themes()],
    tokens: store.tokens().map((token) => ({ ...token }) as unknown as Json),
    restyled: outcome.restyled,
    savedIds: store.saved.map((def) => def.id),
    saved: store.saved.map((def) => ({ ...def }) as unknown as Json),
    frames: [...store.restyled.values()],
    omitted: 0,
    tooLarge: store.documentsLeftOut,
  }
  if (JSON.stringify(whole).length <= RENDERED_ANSWER_CHARS) return whole
  /* everything it carries counted: the documents go first, then frames from the end of the list */
  const frames = whole.frames.map(({ frame, htmlLength, storedLength }) => ({ frame, htmlLength, storedLength }))
  const answer = { ...whole, frames, tooLarge: true }
  let size = JSON.stringify(answer).length
  while (size > RENDERED_ANSWER_CHARS && frames.length) size -= JSON.stringify(frames.pop()).length + 1
  return { ...answer, omitted: whole.frames.length - frames.length }
}

export function isDryComponentCommand(command: DryRunCommand): command is DryRunComponentCommand {
  return isComponentCommand(command)
}

/** The command as shared/componentCommands.ts takes it. Its shape was checked once, where it
 *  arrived (`checkDryRun`); what an agent sent inside it (props, overrides) is the command's
 *  own to check, and the two types differ only there. */
function asComponentCommand(command: DryRunComponentCommand): ComponentCommand {
  return command as ComponentCommand
}

/** A component command run over the actor's rows, answered as the dry run answers it: a
 *  refusal of the command's own (`ComponentError`), a name a library may publish (`needs`),
 *  or what it would commit. Anything else (the parse budget, a frame that cannot be rendered
 *  whole, the storage) rejects the call. */
export function dryComponentRun(
  db: SqlDatabase,
  canvasId: string,
  revision: number,
  command: DryRunComponentCommand | DryRunLibraryCommand,
  settings: DryRunSettings,
  options: WriteStoreOptions & { usage?: ActorUsage },
): DryRunAnswer {
  const store = new ActorComponentStore(db, canvasId, settings, asLibraryFields(command), options)
  let result: DryRunComponentResult | undefined
  let refused: string | undefined
  try {
    if (isDryLibraryCommand(command)) {
      const library = asLibraryCommand(command)
      /* the store read the command's attachment (`library`, required of these commands) */
      const attached = store.library ?? new AttachedLibrary({})
      result = libraryResultOf(
        store,
        withIdStream(store.ids.seed, () => runLibraryCommand(store, library, attached)),
      )
    } else result = resultOf(runComponentCommand(store, asComponentCommand(command)))
    /* the tokens of what its frame writes took up, as the server carries them once they land */
    store.carryPending()
  } catch (error) {
    if (!(error instanceof ComponentError)) throw error
    refused = error.message
  }
  if (store.needs.size) return needsAnswer(revision, store.needs)
  if (!result) return { ok: false, revision, refusal: { kind: 'component', message: refused ?? '' } }
  return componentsAnswer(revision, result, store)
}

export function isDryLibraryCommand(command: DryRunCommand): command is DryRunLibraryCommand {
  return isLibraryCommand(command)
}

/** The command as shared/libraryCommands.ts takes it: its shape was checked where it arrived
 *  (`checkDryRun`), and its snapshots, definitions and tokens are the JSON the server holds
 *  them as, which this file declares only as JSON. */
function asLibraryCommand(command: DryRunLibraryCommand): LibraryCommand {
  return command as unknown as LibraryCommand
}

/** What a command says of the libraries, as the stores take it (checked where it arrived). */
export function asLibraryFields(
  command: { by: string; ids?: DryRunCommandIds; agent?: boolean } & DryRunLibraryFields,
) {
  return command as unknown as { by: string; ids?: DryRunCommandIds; agent?: boolean } & LibraryFields
}

export function needsAnswer(revision: number, needs: ReadonlySet<string>): DryRunAnswer {
  return { ok: false, revision, refusal: { kind: 'needs', names: [...needs] } }
}

/** A library command's outcome as the dry run answers it; `carry-library-tokens` carries here. */
function libraryResultOf(store: ActorComponentStore, outcome: LibraryOutcome): DryRunComponentResult {
  switch (outcome.type) {
    case 'import-component':
      return { type: outcome.type, component: outcome.component.id }
    case 'sync-component':
      return { type: outcome.type, component: outcome.component.id, updated: outcome.updated }
    case 'sync-library-updates':
      return { type: outcome.type, waiting: outcome.waiting, updated: outcome.updated.map((def) => def.id) }
    case 'pull-library':
      return {
        type: outcome.type,
        updated: outcome.updated,
        framesChanged: outcome.frames.size,
        approvalsWithdrawn: [...outcome.frames.values()].filter(Boolean).length,
        ...(outcome.refusal === undefined ? {} : { refusal: outcome.refusal }),
      }
    case 'carry-library-tokens': {
      const before = store.carried.length
      store.carryLibraryTokens(outcome.adopted)
      return { type: outcome.type, created: store.carried.slice(before) }
    }
  }
}

function resultOf(outcome: ComponentOutcome): DryRunComponentResult {
  switch (outcome.type) {
    case 'create-component':
      return {
        type: outcome.type,
        component: outcome.created.component.id,
        inferred: outcome.created.inferred,
      }
    case 'create-components':
      return {
        type: outcome.type,
        entries: outcome.entries.map((entry) =>
          entry.ok ? { ok: true as const, component: entry.component.id, inferred: entry.inferred } : entry,
        ),
      }
    case 'update-component': {
      const { component, impact, propagation } = outcome.result
      return { type: outcome.type, component: component.id, impact, propagation }
    }
    case 'delete-component': {
      const { component_id, deleted, instances_kept, frames } = outcome.result
      return { type: outcome.type, component: component_id, deleted, instancesKept: instances_kept, frames }
    }
    case 'restore-component':
      return { type: outcome.type, component: outcome.result.component.id, main: outcome.result.main }
    case 'insert-instance':
      return { type: outcome.type, frameId: outcome.frame.id, instanceId: outcome.instanceId }
    case 'change-instances':
      return {
        type: outcome.type,
        frameId: outcome.frame.id,
        missing: outcome.missing,
        ...(outcome.detached === undefined ? {} : { detached: outcome.detached }),
      }
  }
}

/**
 * A component command's answer, bounded as the token commands' is: everything it carries
 * counts. Over one answer, the documents and definitions go first (their sizes and ids stay),
 * then written frames from the end of the list (`omitted`).
 */
function componentsAnswer(revision: number, result: DryRunComponentResult, store: ActorComponentStore): DryRunAnswer {
  const written = [...store.wroteFrames.values()]
  const issues = Object.fromEntries(
    written.flatMap(({ frame }) => {
      const said = store.issuesOf(frame.id)
      return said.length ? [[frame.id, said.map(({ code, message }) => ({ code, message }))]] : []
    }),
  )
  const sized = written.map(({ frame, html, stored }) => ({
    frame,
    ...(html === undefined ? {} : { htmlLength: html.length }),
    ...(stored === undefined ? {} : { storedLength: stored.length }),
  }))
  const carried = {
    ok: true as const,
    kind: 'components' as const,
    revision,
    result,
    issues,
    pages: [...store.addedPages],
    queued: [...store.queued],
    savedIds: store.saved.map((def) => def.id),
    ...(store.adopted.length || store.carried.length
      ? { library: { adopted: store.adopted.map((def) => def.id), carried: [...store.carried] } }
      : {}),
    omitted: 0,
  }
  const whole: DryRunComponentsAnswer = {
    ...carried,
    frames: written.map((entry, at) => ({ ...sized[at]!, ...documentsOf(entry) })),
    saved: store.saved.map((def) => ({ ...def }) as unknown as Json),
    tooLarge: false,
  }
  if (JSON.stringify(whole).length <= RENDERED_ANSWER_CHARS) return whole
  const frames = [...sized]
  const answer: DryRunComponentsAnswer = { ...carried, frames, tooLarge: true }
  let size = JSON.stringify(answer).length
  while (size > RENDERED_ANSWER_CHARS && frames.length) size -= JSON.stringify(frames.pop()).length + 1
  return { ...answer, omitted: written.length - frames.length }
}

function documentsOf({ html, stored }: { html?: string; stored?: string }) {
  return { ...(html === undefined ? {} : { html }), ...(stored === undefined ? {} : { stored }) }
}
