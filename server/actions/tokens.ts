import { env } from '../env.ts'
import { afterCommit, atomic } from '../journal.ts'
import { bumpRevision } from '../components.ts'
import { store } from '../store.ts'
import * as thumbs from '../thumbs.ts'
import {
  advanceInstanceMarks,
  applyRename,
  renameInComponents,
  renameTokenRefs,
  restylesNoFrame,
  valuesOf,
  type MarkAdvance,
  type RestyleCause,
  type TokenRename,
} from '../tokenRenames.ts'
import { withCanvasStyles } from '../canvasFaces.ts'
import { fontsForCanvas } from '../fonts.ts'
import { sameStored, storedHtml } from '../frameCompose.ts'
import {
  MAX_TOKENS,
  MAX_TOKEN_DESCRIPTION,
  MAX_TOKEN_THEMES,
  aliasOf,
  isThemeName,
  isTokenName,
  isTokenType,
  normalizeTokenName,
  normalizeTokenValue,
  resolveToken,
  usesToken,
  type DesignToken,
  type TokenEdit,
  type TokenResult,
  type TokenType,
} from '../../shared/designTokens.ts'
import type { Actor } from '../../shared/types.ts'
import { broadcastComponent } from './componentEvents.ts'
import { streams, reveals, sharedSpan, revealDuration } from './playback.ts'
import { setKey, edit, broadcast, logActivity, touch } from './effects.ts'

/* ------------------------------------------------------------------ */
/* Design tokens: a canvas's named design values (shared/designTokens) */
/* — CSS custom properties frames use as var(--name). A change rewrites */
/* the managed block in every frame that names the token.              */
/* ------------------------------------------------------------------ */

function tokenError(name: string, message: string): TokenResult {
  return { name, result: 'error', message }
}

/** Why a value cannot be written, or null when it can: the literal is one
 *  clean declaration, an alias names a token that exists (in the canvas or
 *  earlier in the same batch) and does not loop back. */
function valueProblem(
  tokens: readonly DesignToken[],
  name: string,
  value: string,
  themes: Record<string, string> = {},
): string | null {
  for (const candidate of [value, ...Object.values(themes)]) {
    const target = aliasOf(candidate)
    if (!target) continue
    if (target === name) return 'a token cannot alias itself'
    if (!tokens.some((t) => t.name === target)) return `aliases ${target}, which does not exist — create it first`
  }
  const probe: DesignToken[] = [
    ...tokens.filter((t) => t.name !== name),
    { name, type: 'color', value, themes, order: 0, updatedAt: 0, updatedBy: '' },
  ]
  /* a chain is followed per theme, each token under its value there */
  const every = new Set<string | undefined>([undefined])
  for (const token of probe) for (const theme of Object.keys(token.themes ?? {})) every.add(theme)
  for (const theme of every) {
    if (resolveToken(probe, name, theme) === null)
      return theme ? `aliasing would loop in ${theme}` : 'aliasing would loop'
  }
  return null
}

/** The theme values of an input, normalized: null when one is unusable or
 *  the theme name is not one, undefined when none were given. A null entry
 *  (an edit) removes that theme's value. */
function cleanThemes(
  value: unknown,
): { themes: Record<string, string>; removed: string[] } | undefined | { error: string } {
  if (value === undefined) return undefined
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return { error: 'themes must be an object' }
  const themes: Record<string, string> = {}
  const removed: string[] = []
  for (const [theme, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!isThemeName(theme)) return { error: `invalid theme name “${theme}” — use a lowercase slug like "dark"` }
    if (raw === null) {
      removed.push(theme)
      continue
    }
    const text = normalizeTokenValue(raw)
    if (text === null) return { error: `invalid value for theme ${theme} — one CSS value, no semicolons or braces` }
    themes[theme] = text
  }
  return { themes, removed }
}

/** Declare any theme a token names that the canvas does not have yet. */
function declareThemes(canvasId: string, themes: Record<string, string>, by: string): string | null {
  const known = store.getTokenThemes(canvasId)
  const fresh = Object.keys(themes).filter((theme) => !known.includes(theme))
  if (!fresh.length) return null
  if (known.length + fresh.length > MAX_TOKEN_THEMES) return `a canvas has at most ${MAX_TOKEN_THEMES} token themes`
  store.setTokenThemes(canvasId, [...known, ...fresh], by)
  return null
}

function cleanDescription(value: unknown): string | undefined | null {
  if (value === undefined) return undefined
  if (typeof value !== 'string') return null
  const text = value.replace(/\s+/g, ' ').trim()
  return text.length > MAX_TOKEN_DESCRIPTION ? null : text
}

/** Rewrite every frame whose managed token block no longer matches the
 *  canvas's tokens (and, on a rename, the references to the old name). An
 *  annotation write: nothing a reviewer signed off on moved, so sign-off
 *  stands and no version is filed. Returns how many frames changed. */
/** Renames a frame with an open append stream still has to take, with the instance marks
 *  they moved: applied when the stream closes, done chunk or idle. */
export const pendingRenames = new Map<string, { rename: TokenRename; marks: readonly MarkAdvance[] }[]>()

/** A rename followed into the canvas's own component definitions (server/tokenRenames.ts):
 *  each revision saved and told to the room, as any revision is. The instance marks it moved. */
function renameInCanvasComponents(canvasId: string, rename: TokenRename, actor: Actor): MarkAdvance[] {
  return renameInComponents(
    store.getComponents(canvasId),
    rename,
    (def) => bumpRevision(def, actor.name),
    (def) => {
      store.saveComponent(canvasId, def)
      const saved = store.getComponents(canvasId).find((candidate) => candidate.id === def.id) ?? def
      broadcastComponent(canvasId, saved, actor)
      return saved
    },
  )
}

/** Rewrite every frame whose source the canvas's tokens (and, on a rename, the rename and the
 *  instance marks it moved) change, as an annotation. Runs in one step on the event loop, so a
 *  write that names no font reads no frame (`restylesNoFrame`). Returns how many frames changed. */
function restyleTokenFrames(canvasId: string, actor: Actor, cause: RestyleCause): number {
  const canvas = store.getCanvas(canvasId)
  if (!canvas) return 0
  const supplies = { tokens: canvas.tokens ?? [], fonts: fontsForCanvas(canvas) }
  if (restylesNoFrame(cause, supplies, env.DOOP_LEAN_FRAME_STORAGE)) return 0
  const [rename, marks]: [TokenRename | undefined, readonly MarkAdvance[]] =
    'rename' in cause ? [cause.rename, cause.marks] : [undefined, []]
  let changed = 0
  for (const frame of [...canvas.frames]) {
    /* an open append stream gets its block, and any rename, with its done chunk */
    if (streams.has(frame.id)) {
      if (rename) setKey(pendingRenames, frame.id, [...(pendingRenames.get(frame.id) ?? []), { rename, marks }])
      continue
    }
    let html = frame.html
    if (rename) html = advanceInstanceMarks(applyRename(html, rename), marks)
    html = storedHtml(canvasId, withCanvasStyles(canvasId, html))
    /* lean storage: a value is not in the frame, so only a rename, a theme attribute or
       a font face that comes or goes with the change is a reason to write it */
    if (sameStored(canvasId, html, frame.html)) continue
    const prevHtml = frame.html
    const updated = store.updateFrame(frame.id, { html }, actor.name, { annotation: true })
    if (!updated) continue
    afterCommit(() => thumbs.purge(frame.id))
    const openReveal = reveals.get(frame.id)
    if (openReveal) {
      /* mid-playback: rewind to where the documents diverge, as a rewrite does */
      edit(openReveal).shown = Math.min(openReveal.shown, sharedSpan(prevHtml, updated.html).prefix)
      openReveal.deadline = Date.now() + revealDuration(updated.html.length - openReveal.shown)
    } else broadcast(canvasId, { type: 'frame:updated', frame: updated, actor })
    changed++
  }
  return changed
}

function tokenSummary(results: TokenResult[], verb: string): string {
  const names = results.filter((r) => r.result !== 'error').map((r) => r.name)
  if (!names.length) return ''
  return names.length <= 3
    ? `${verb} the design token${names.length > 1 ? 's' : ''} ${names.join(', ')}`
    : `${verb} ${names.length} design tokens`
}

/** Add tokens; one result per entry, errors in-band so a batch with one bad
 *  entry still lands the rest. Returns undefined when the canvas is missing. */
export const createTokens = atomic(function createTokens(
  canvasId: string,
  inputs: unknown[],
  actor: Actor,
): TokenResult[] | undefined {
  const canvas = store.getCanvas(canvasId)
  if (!canvas) return undefined
  const results: TokenResult[] = []
  const accepted: {
    name: string
    type: TokenType
    value: string
    themes?: Record<string, string>
    description?: string
  }[] = []
  const pending: DesignToken[] = [...(canvas.tokens ?? [])]
  for (const raw of inputs) {
    const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
    const name = normalizeTokenName(input.name)
    if (!isTokenName(name)) {
      results.push(tokenError(name || '?', `invalid name “${name}” — letters, digits, hyphens and underscores only`))
      continue
    }
    if (!isTokenType(input.type)) {
      results.push(tokenError(name, `unknown token type “${String(input.type)}”`))
      continue
    }
    const value = normalizeTokenValue(input.value)
    if (value === null) {
      results.push(tokenError(name, 'invalid value — one CSS value, no semicolons or braces'))
      continue
    }
    const description = cleanDescription(input.description)
    if (description === null) {
      results.push(tokenError(name, `description must be text under ${MAX_TOKEN_DESCRIPTION} characters`))
      continue
    }
    if (pending.some((t) => t.name === name)) {
      results.push(tokenError(name, 'a token with this name already exists — change it with set_tokens'))
      continue
    }
    if (pending.length >= MAX_TOKENS) {
      results.push(tokenError(name, `this canvas already has ${MAX_TOKENS} tokens`))
      continue
    }
    const cleaned = cleanThemes(input.themes)
    if (cleaned && 'error' in cleaned) {
      results.push(tokenError(name, cleaned.error))
      continue
    }
    const themes = cleaned?.themes ?? {}
    const problem = valueProblem(pending, name, value, themes)
    if (problem) {
      results.push(tokenError(name, problem))
      continue
    }
    const declared = declareThemes(canvasId, themes, actor.name)
    if (declared) {
      results.push(tokenError(name, declared))
      continue
    }
    const token: DesignToken = { name, type: input.type, value, order: pending.length + 1, updatedAt: 0, updatedBy: '' }
    pending.push(token)
    accepted.push({
      name,
      type: input.type,
      value,
      ...(Object.keys(themes).length ? { themes } : {}),
      ...(description ? { description } : {}),
    })
    results.push({ name, result: 'created' })
  }
  if (accepted.length) {
    store.setTokens(canvasId, accepted, actor.name)
    /* frames that already name the token (a recreate, an agent that wrote
       var() first) start resolving it now */
    const restyled = restyleTokenFrames(canvasId, actor, { values: accepted.flatMap(valuesOf) })
    broadcast(canvasId, {
      type: 'tokens',
      tokens: store.getTokens(canvasId),
      themes: store.getTokenThemes(canvasId),
      actor,
    })
    const summary = tokenSummary(results, 'added')
    logActivity(
      canvasId,
      actor,
      restyled ? `${summary} (${restyled} frame${restyled === 1 ? '' : 's'} restyled)` : summary,
    )
    touch(canvasId, actor)
  }
  return results
})

/** Change, rename or delete tokens by name, in order; one result per entry.
 *  Every frame naming a changed token is restyled before this returns. */
export const setTokens = atomic(function setTokens(
  canvasId: string,
  edits: TokenEdit[],
  actor: Actor,
): TokenResult[] | undefined {
  if (!store.getCanvas(canvasId)) return undefined
  const results: TokenResult[] = []
  const renames: TokenRename[] = []
  /* every value this batch sets, each theme's included: what a font could come from */
  const written: string[] = []
  let touched = 0
  for (const edit of edits) {
    const tokens = store.getTokens(canvasId)
    const name = normalizeTokenName(edit.name)
    const token = tokens.find((t) => t.name === name)
    if (!token) {
      results.push(tokenError(name || '?', `no token named “${name}”`))
      continue
    }
    if (edit.delete) {
      const dependant = tokens.find(
        (t) => aliasOf(t.value) === name || Object.values(t.themes ?? {}).some((v) => aliasOf(v) === name),
      )
      if (dependant) {
        results.push(tokenError(name, `${dependant.name} aliases it — change that token first`))
        continue
      }
      store.deleteToken(canvasId, name)
      results.push({ name, result: 'deleted' })
      touched++
      continue
    }
    const type = edit.type === undefined ? token.type : edit.type
    if (!isTokenType(type)) {
      results.push(tokenError(name, `unknown token type “${String(edit.type)}”`))
      continue
    }
    const value = edit.value === undefined ? token.value : normalizeTokenValue(edit.value)
    if (value === null) {
      results.push(tokenError(name, 'invalid value — one CSS value, no semicolons or braces'))
      continue
    }
    const description = cleanDescription(edit.description)
    if (description === null) {
      results.push(tokenError(name, `description must be text under ${MAX_TOKEN_DESCRIPTION} characters`))
      continue
    }
    const cleaned = cleanThemes(edit.themes)
    if (cleaned && 'error' in cleaned) {
      results.push(tokenError(name, cleaned.error))
      continue
    }
    const themes = { ...token.themes, ...cleaned?.themes }
    for (const theme of cleaned?.removed ?? []) delete themes[theme]
    const problem = valueProblem(tokens, name, value, themes)
    if (problem) {
      results.push(tokenError(name, problem))
      continue
    }
    /* every check before any write: a refused edit changes nothing */
    let newName = name
    if (edit.newName !== undefined && normalizeTokenName(edit.newName) !== name) {
      newName = normalizeTokenName(edit.newName)
      if (!isTokenName(newName)) {
        results.push(tokenError(name, `invalid name “${newName}” — letters, digits, hyphens and underscores only`))
        continue
      }
      if (tokens.some((t) => t.name === newName)) {
        results.push(tokenError(name, `a token named ${newName} already exists`))
        continue
      }
    }
    const declared = declareThemes(canvasId, themes, actor.name)
    if (declared) {
      results.push(tokenError(name, declared))
      continue
    }
    if (newName !== name) {
      store.renameToken(canvasId, name, newName, actor.name)
      /* every var() reference to the old name in another token's values
         follows it, whole-value aliases and references inside expressions alike */
      const referencing = store
        .getTokens(canvasId)
        .filter((t) => [t.value, ...Object.values(t.themes ?? {})].some((v) => usesToken(v, name)))
        .map((t) => ({
          name: t.name,
          type: t.type,
          value: renameTokenRefs(t.value, name, newName),
          themes: Object.fromEntries(
            Object.entries(t.themes ?? {}).map(([theme, v]) => [theme, renameTokenRefs(v, name, newName)]),
          ),
          description: t.description,
        }))
      if (referencing.length) store.setTokens(canvasId, referencing, actor.name)
      written.push(...referencing.flatMap(valuesOf))
      renames.push({ kind: 'token', from: name, to: newName })
    }
    store.setTokens(
      canvasId,
      [
        {
          name: newName,
          type,
          value,
          themes,
          description: description === undefined ? token.description : description,
          ...(typeof edit.order === 'number' && Number.isFinite(edit.order) ? { order: edit.order } : {}),
        },
      ],
      actor.name,
    )
    written.push(...valuesOf({ value, themes }))
    results.push({ name: newName, result: 'updated' })
    touched++
  }
  if (touched) {
    let restyled = 0
    for (const rename of renames)
      restyled += restyleTokenFrames(canvasId, actor, {
        rename,
        marks: renameInCanvasComponents(canvasId, rename, actor),
      })
    restyled += restyleTokenFrames(canvasId, actor, { values: written })
    broadcast(canvasId, {
      type: 'tokens',
      tokens: store.getTokens(canvasId),
      themes: store.getTokenThemes(canvasId),
      actor,
    })
    const summary = tokenSummary(results, 'changed')
    logActivity(
      canvasId,
      actor,
      restyled ? `${summary} (${restyled} frame${restyled === 1 ? '' : 's'} restyled)` : summary,
    )
    touch(canvasId, actor)
  }
  return results
})

/** Replace the canvas's token themes (order included): a theme that leaves
 *  takes its values with it, and every frame is restyled. Throws on bad
 *  input with a message for the caller's error channel. */
/** A theme list (or its renames) that `setTokenThemes` refuses as asked: the caller's answer
 *  is "invalid themes" with this message. Anything else it throws is not a refusal of the list. */
export class TokenThemesError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TokenThemesError'
  }
}

export const setTokenThemes = atomic(function setTokenThemes(
  canvasId: string,
  themes: unknown,
  actor: Actor,
  renames: unknown = [],
): string[] | undefined {
  if (!store.getCanvas(canvasId)) return undefined
  if (!Array.isArray(themes)) throw new TokenThemesError('themes must be an array of names')
  if (!Array.isArray(renames)) throw new TokenThemesError('renames must be an array of { from, to }')
  /* every check runs against a simulated list before anything is written,
     so a bad request changes nothing */
  const before = store.getTokenThemes(canvasId)
  let simulated = [...before]
  const moves: { from: string; to: string }[] = []
  for (const raw of renames) {
    const entry = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {}
    const from = typeof entry.from === 'string' ? entry.from.trim().toLowerCase() : ''
    const to = typeof entry.to === 'string' ? entry.to.trim().toLowerCase() : ''
    if (!isThemeName(to))
      throw new TokenThemesError(`invalid theme name “${String(entry.to)}” — use a lowercase slug like "dark"`)
    if (from === to) continue
    if (!simulated.includes(from)) throw new TokenThemesError(`no theme named “${from}”`)
    if (simulated.includes(to)) throw new TokenThemesError(`a theme named “${to}” already exists`)
    simulated = simulated.map((theme) => (theme === from ? to : theme))
    moves.push({ from, to })
  }
  const names: string[] = []
  for (const raw of themes) {
    const theme = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
    if (!isThemeName(theme))
      throw new TokenThemesError(`invalid theme name “${String(raw)}” — use a lowercase slug like "dark"`)
    if (!names.includes(theme)) names.push(theme)
  }
  if (names.length > MAX_TOKEN_THEMES)
    throw new TokenThemesError(`a canvas has at most ${MAX_TOKEN_THEMES} token themes`)
  const same = simulated.length === names.length && simulated.every((theme, i) => theme === names[i])
  if (same && !moves.length) return names

  let restyled = 0
  for (const move of moves) {
    store.renameTokenTheme(canvasId, move.from, move.to, actor.name)
    const rename: TokenRename = { kind: 'theme', ...move }
    restyled += restyleTokenFrames(canvasId, actor, {
      rename,
      marks: renameInCanvasComponents(canvasId, rename, actor),
    })
  }
  if (!same) store.setTokenThemes(canvasId, names, actor.name)
  /* a theme that leaves takes values out of the token block, and nothing else changes */
  restyled += restyleTokenFrames(canvasId, actor, { values: [] })
  broadcast(canvasId, { type: 'tokens', tokens: store.getTokens(canvasId), themes: names, actor })
  logActivity(
    canvasId,
    actor,
    `set the token themes to ${names.length ? names.join(', ') : 'none'}${restyled ? ` (${restyled} frame${restyled === 1 ? '' : 's'} restyled)` : ''}`,
  )
  touch(canvasId, actor)
  return names
})
