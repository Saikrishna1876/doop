import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { credentialsPath } from './project.ts'

/**
 * What `doop import paper` remembers of a Paper file between runs, in `paper-cache.json` beside
 * the credentials: its name, its artboards and its tokens. Paper rations MCP calls (a weekly limit
 * on its free plan), and all three cost a call each to ask again, so an import by name after the
 * first one is the one `get_jsx` call. Tokens are kept with the hash Paper sends with every answer
 * and are asked for again when it moves; the artboard list is asked for again when a name is not
 * in it, when everything is imported, and under `--refresh`.
 */

export interface PaperArtboard {
  id: string
  name: string
  width?: number
  height?: number
  /** where it sits on Paper's canvas, which tells artboards of one name apart */
  x?: number
  y?: number
}

export interface PaperToken {
  name: string
  type: string
  value: string | number
  description?: string
}

interface CachedPaperFile {
  name?: string
  artboards?: PaperArtboard[]
  tokens?: { hash: string; items: PaperToken[] }
}

export type PaperCache = Record<string, CachedPaperFile>

function cachePath(env: NodeJS.ProcessEnv): string {
  return join(dirname(credentialsPath(env)), 'paper-cache.json')
}

export function readPaperCache(env: NodeJS.ProcessEnv): PaperCache {
  const path = cachePath(env)
  if (!existsSync(path)) return {}
  try {
    const cache: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return typeof cache === 'object' && cache !== null ? (cache as PaperCache) : {}
  } catch {
    return {}
  }
}

export function writePaperCache(env: NodeJS.ProcessEnv, cache: PaperCache): void {
  const path = cachePath(env)
  mkdirSync(dirname(path), { recursive: true })
  const draft = `${path}.${process.pid}.tmp`
  writeFileSync(draft, `${JSON.stringify(cache)}\n`, { mode: 0o600 })
  renameSync(draft, path)
}
