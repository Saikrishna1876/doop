import { isDeepStrictEqual } from 'node:util'
import { markRenderRev, type ComponentDef } from '../shared/components.ts'
import type { CanvasSupplies } from '../shared/frameCommands.ts'
import { restylesNoFrame, runTokenCommand, type TokenCommand } from '../shared/tokenCommands.ts'
import { streamState } from './actions/playback.ts'
import { isActorCanvas } from './actorCanvasRegistry.ts'
import { sameDefinitions } from './actorRender.ts'
import { canvasSupplies } from './canvasFaces.ts'
import { env } from './env.ts'
import { frameThread, WORKER_THRESHOLD } from './frameThread.ts'
import { loadedHtmlLength, htmlLoaded } from './frameHtml.ts'
import { store } from './store.ts'
import type restyle from './tokenRestyleWorker.ts'
import type { RestylePass } from './tokenRestyleWorker.ts'
import { keepThemes, moveTheme, upsertTokens } from './tokenState.ts'
import { chargeWorkerWork } from './workBudget.ts'

const render = frameThread<Parameters<typeof restyle>[0], ReturnType<typeof restyle>>(
  new URL('./tokenRestyleWorker.ts', import.meta.url),
)

/** The journal exposes writes immediately. Run the shared command on private data to
 * find what each pass will read, without holding a live mutation across an await. */
function plan(command: TokenCommand, defs: ComponentDef[], before: CanvasSupplies) {
  const components = [...defs]
  const tokens = structuredClone([...before.tokens])
  let themes = [...before.themes]
  const passes: RestylePass[] = []
  const leanFrames = env.DOOP_LEAN_FRAME_STORAGE
  runTokenCommand(
    {
      tokens: () => tokens,
      themes: () => themes,
      components: () => components,
      setTokens: (inputs, by) => upsertTokens(tokens, inputs, by, 0),
      renameToken(name, newName) {
        tokens.find((token) => token.name === name)!.name = newName
      },
      deleteToken(name) {
        tokens.splice(
          tokens.findIndex((token) => token.name === name),
          1,
        )
      },
      setThemes(names, by) {
        themes = names
        keepThemes(tokens, names, by, 0)
      },
      renameTheme(from, to, by) {
        themes = themes.map((theme) => (theme === from ? to : theme))
        moveTheme(tokens, from, to, by, 0)
      },
      saveComponent(def) {
        const at = components.findIndex((other) => other.id === def.id)
        markRenderRev(def, components[at])
        components[at] = def
      },
      restyleFrames(cause) {
        const supplies = { ...before, tokens, themes }
        if (!restylesNoFrame(cause, supplies, leanFrames)) {
          // Non-lean theme changes can restyle once before themes are dropped and again after.
          passes.push({
            steps: 'renames' in cause ? cause.renames : [],
            source: { components: [...components], supplies: structuredClone(supplies), leanFrames },
          })
        }
        return 0
      },
    },
    command,
  )
  return passes
}

export type PreparedRestyles = Map<string, { prior: string; html: string | null }>[]

/** Bound each message and give other canvases a turn between batches. Only changed
 * documents cross back. Keep the exact input for each pass to check at commit. */
async function prepare(passes: RestylePass[], frames: { id: string; html: string }[]) {
  const prepared: PreparedRestyles = passes.map(() => new Map())
  for (let at = 0; at < frames.length;) {
    const start = at
    let size = 0
    while (at < frames.length && size < 1024 * 1024) size += frames[at++]!.html.length
    const batch = frames.slice(start, at)
    const reply = await render({ passes, frames: batch.map((frame) => frame.html) })
    chargeWorkerWork(reply)
    reply.changes.forEach((changes, pass) => {
      changes.forEach((html, i) => {
        const frame = batch[i]!
        prepared[pass]!.set(frame.id, { prior: frame.html, html })
        if (html !== null) frame.html = html
      })
    })
  }
  return prepared
}

export function withTokenRestyles<T>(
  canvasId: string,
  command: TokenCommand,
  commit: (prepared?: PreparedRestyles) => T,
  retry = true,
): T | Promise<T> {
  const canvas = store.getCanvas(canvasId)
  if (!canvas?.frames.length) return commit()
  const defs = [...(canvas.components ?? [])]
  const before = canvasSupplies(canvas)
  const passes = plan(command, defs, before)
  if (!passes.length) return commit()
  let size = 0
  if (!canvas.frames.some((frame) => htmlLoaded(frame) && (size += loadedHtmlLength(frame)) >= WORKER_THRESHOLD))
    return commit()
  const snapshot = structuredClone(before)
  const frames = canvas.frames.filter((frame) => !streamState(frame.id)).map(({ id, html }) => ({ id, html }))
  return prepare(passes, frames).then((prepared) => {
    const current = store.getCanvas(canvasId)
    if (isActorCanvas(canvasId) || current?.frameStore === 'actor')
      throw new Error('Canvas moved to an actor during token restyling')
    if (
      current !== canvas ||
      !sameDefinitions(current.components ?? [], defs) ||
      !isDeepStrictEqual(canvasSupplies(current), snapshot)
    )
      return retry ? withTokenRestyles(canvasId, command, commit, false) : commit()
    return commit(prepared)
  })
}
