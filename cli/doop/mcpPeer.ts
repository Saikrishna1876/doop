import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { createInterface } from 'node:readline'
import { CliError, EXIT } from './errors.ts'

/**
 * Another program's MCP server, called as a plain client: `initialize`, then `tools/list` and
 * `tools/call`. MCP is JSON-RPC, so reading a design tool's file through its MCP server takes no
 * model. Two transports: a command spoken to over stdin and stdout (one JSON message a line), or
 * a Streamable HTTP endpoint (one POST a message, answered as JSON or as an event stream).
 */

export interface Peer {
  tools(): Promise<string[]>
  /** A tool's answer: the text of each block it sent, in order. */
  call(tool: string, args: Record<string, unknown>): Promise<string[]>
  close(): void
}

interface Answer {
  id?: number
  result?: {
    protocolVersion?: unknown
    content?: { type: string; text?: string }[]
    isError?: boolean
    tools?: { name: string }[]
  }
  error?: { message?: string }
}

type Send = (method: string, params: Record<string, unknown>, notify?: boolean) => Promise<Answer>

const REQUEST_TIMEOUT_MS = 60_000

const HELLO = {
  protocolVersion: '2025-06-18',
  capabilities: {},
  clientInfo: { name: 'doop-cli', version: '1' },
}

// Streamable HTTP peers can negotiate the original desktop revision too.
const HTTP_VERSIONS = new Set([HELLO.protocolVersion, '2025-03-26'])

function overStdio(command: string, what: string): { send: Send; close: () => void } {
  const child: ChildProcessWithoutNullStreams = spawn(command, { shell: true, stdio: ['pipe', 'pipe', 'pipe'] })
  const waiting = new Map<number, { resolve: (answer: Answer) => void; reject: (error: Error) => void }>()
  let stderr = ''
  let nextId = 1
  const gone = (reason: string) => {
    const error = new CliError(`${what} (${command}) ${reason}${stderr ? `: ${stderr.trim().slice(0, 300)}` : ''}`)
    for (const { reject } of waiting.values()) reject(error)
    waiting.clear()
  }
  child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString()))
  child.on('error', (error) => gone(`could not start: ${error.message}`))
  child.on('close', (code) => gone(`ended with exit code ${code}`))
  child.stdin.on('error', () => {})
  createInterface({ input: child.stdout }).on('line', (line) => {
    let answer: Answer
    try {
      answer = JSON.parse(line) as Answer
    } catch {
      return
    }
    if (typeof answer.id !== 'number') return
    waiting.get(answer.id)?.resolve(answer)
    waiting.delete(answer.id)
  })
  return {
    send(method, params, notify = false) {
      if (notify) {
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method, params })}\n`)
        return Promise.resolve({})
      }
      const id = nextId++
      return new Promise<Answer>((resolve, reject) => {
        const timer = setTimeout(() => {
          waiting.delete(id)
          reject(new CliError(`${what} did not answer ${method} within ${REQUEST_TIMEOUT_MS / 1000}s`))
        }, REQUEST_TIMEOUT_MS)
        waiting.set(id, {
          resolve: (answer) => {
            clearTimeout(timer)
            resolve(answer)
          },
          reject: (error) => {
            clearTimeout(timer)
            reject(error)
          },
        })
        child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`)
      })
    },
    close: () => {
      child.removeAllListeners('close')
      child.kill()
    },
  }
}

/** The answer to request `id` in an HTTP body: the JSON itself, or the event of a stream that carries it. */
function answerIn(body: string, id: number): Answer | undefined {
  const candidates = body.trimStart().startsWith('{')
    ? [body]
    : body.split(/\r?\n/).flatMap((line) => (line.startsWith('data:') ? [line.slice(5)] : []))
  for (const candidate of candidates) {
    try {
      const answer = JSON.parse(candidate) as Answer
      if (answer.id === id) return answer
    } catch {
      /* not the answer */
    }
  }
  return undefined
}

function overHttp(url: string, what: string, token: string | undefined): { send: Send; close: () => void } {
  let session: string | undefined
  let version: string | undefined
  let nextId = 1
  return {
    async send(method, params, notify = false) {
      const id = nextId++
      let response: Response
      try {
        response = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json, text/event-stream',
            ...(version && { 'MCP-Protocol-Version': version }),
            ...(session ? { 'Mcp-Session-Id': session } : {}),
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({ jsonrpc: '2.0', ...(notify ? {} : { id }), method, params }),
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        })
      } catch (error) {
        throw new CliError(
          `could not reach ${what} at ${url}: ${error instanceof Error ? error.message : String(error)}`,
        )
      }
      session = response.headers.get('mcp-session-id') ?? session
      if (response.status === 401) throw new CliError(`${what} at ${url} asks for a sign-in`, EXIT.auth)
      if (!response.ok) throw new CliError(`${what} at ${url} answered ${response.status}`)
      if (notify) return {}
      const answer = answerIn(await response.text(), id)
      if (!answer) throw new CliError(`${what} at ${url} sent no answer to ${method}`)
      if (method === 'initialize' && !answer.error) {
        const selected = answer.result?.protocolVersion
        if (typeof selected !== 'string' || !selected) throw new CliError(`${what}: missing MCP protocol version`)
        if (!HTTP_VERSIONS.has(selected)) throw new CliError(`${what}: unsupported MCP protocol version`)
        version = selected
      }
      return answer
    },
    close: () => {},
  }
}

/** Connects to an MCP server: `target` is its http(s) URL (with `token` as its Bearer credential,
 *  when it asks for one), or the command that runs it. */
export async function connectPeer(target: string, what: string, token?: string): Promise<Peer> {
  const { send, close } = /^https?:\/\//.test(target) ? overHttp(target, what, token) : overStdio(target, what)
  const ask: Send = async (method, params) => {
    const answer = await send(method, params)
    if (answer.error) throw new CliError(`${what}: ${answer.error.message ?? `${method} failed`}`)
    return answer
  }
  try {
    await ask('initialize', HELLO)
    await send('notifications/initialized', {}, true)
  } catch (error) {
    close()
    throw error
  }
  return {
    async tools() {
      return ((await ask('tools/list', {})).result?.tools ?? []).map((tool) => tool.name)
    },
    async call(tool, args) {
      const { result } = await ask('tools/call', { name: tool, arguments: args })
      const text = (result?.content ?? []).flatMap((block) => (block.type === 'text' && block.text ? [block.text] : []))
      /* the last block says what went wrong; Paper leads with one naming the file */
      if (result?.isError) throw new CliError(`${what}: ${tool} failed: ${(text.at(-1) ?? '').slice(0, 500)}`)
      return text
    },
    close,
  }
}
