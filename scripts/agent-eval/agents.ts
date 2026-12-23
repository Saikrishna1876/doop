/* How each agent is run: its own CLI, headless, with the doop MCP server as its only tools and the person's own
   sign-in of that CLI. Nothing of the person's setup comes along (settings, hooks, plugins, other MCP servers,
   instructions files): each run starts in an empty folder. Models are pinned, so a later run compares with the
   baseline on the same models; update them together with a new baseline.

   The Doop Agent is the built-in agent, run as the desktop app runs it on a Claude Plan: the run queues a card on
   the canvas, plays the desktop shell's part (polls the relay for the job, runs Claude Code with the job's system
   prompt, the job's run-scoped MCP endpoint and the flags of desktop/src-tauri/src/claude.rs, plus --no-chrome,
   reports the result), so the prompt, the tools and the instructions are the Doop Agent's own. */
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

/** What a run gets. */
export interface RunContext {
  prompt: string
  canvasId: string
  signal: AbortSignal
  /** the recording proxy's base for this run (proxy.ts): `${mcp}/mcp` is the app's MCP endpoint */
  mcp: string
  /** the eval account's agent key */
  key: string
  /** the eval account's signed-in REST client, for the Doop Agent's relay */
  api<T = unknown>(method: string, apiPath: string, body?: unknown, requestSignal?: AbortSignal): Promise<T>
  /** an empty folder of the run's own: the agent's working folder and its transcript */
  dir: string
}

export interface RunOutput {
  ok: boolean
  /** why the CLI run itself failed (not the task) */
  failure?: string
  /** the agent's last words, where its CLI reports them */
  text?: string
  costUsd?: number
}

export interface Agent {
  id: string
  label: string
  run(ctx: RunContext): Promise<RunOutput>
}

/** A run longer than this is stopped and counted as not done; the Doop Agent's own limit is 30 minutes. */
const TIME_LIMIT_MS = 15 * 60_000

/** Runs a command to its end or the time limit, its stdout and stderr in the run's folder; the exit code, or null
 *  when it was stopped. */
export function runCommand(
  command: string,
  args: string[],
  {
    dir,
    input,
    env,
    shell,
    signal,
  }: { dir: string; signal: AbortSignal; input: string; env?: NodeJS.ProcessEnv; shell?: boolean },
): Promise<{ code: number | null; stdout: string }> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted()
    const work = path.join(dir, 'work')
    mkdirSync(work, { recursive: true })
    /* through cmd.exe (an npm install's .cmd launcher), the command is one line, each argument quoted */
    const viaShell = shell === true && process.platform === 'win32'
    const line = [command, ...args.map((arg) => `"${arg.replace(/"/g, '""')}"`)].join(' ')
    /* a Claude Code that finds CLAUDECODE set takes itself for a nested session (claude.rs drops it too), and the
       eval may run from a Claude Code terminal */
    const { CLAUDECODE: _nested, ...inherited } = process.env
    const child = spawn(viaShell ? line : command, viaShell ? [] : args, {
      cwd: work,
      env: { ...inherited, ...env },
      windowsHide: true,
      shell: viaShell,
      /* a process group of its own elsewhere, so the time limit ends the workers a CLI starts too */
      detached: process.platform !== 'win32',
    })
    let stdout = ''
    let stderr = ''
    let stopped = false
    child.stdout.on('data', (chunk: Buffer) => (stdout += chunk.toString('utf8')))
    child.stderr.on('data', (chunk: Buffer) => (stderr += chunk.toString('utf8')))
    const stop = () => {
      if (stopped || !child.pid) return
      stopped = true
      if (process.platform === 'win32') {
        spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }).on('error', () =>
          child.kill(),
        )
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL')
        } catch (error) {
          // The process group may already have exited before the streams closed.
          if ((error as NodeJS.ErrnoException).code !== 'ESRCH') child.kill('SIGKILL')
        }
      }
    }
    const timer = setTimeout(stop, TIME_LIMIT_MS)
    signal.addEventListener('abort', stop, { once: true })
    let inputError: Error | undefined
    child.stdin.on('error', (error) => {
      if (!stopped) {
        inputError = error
        stop()
      }
    })
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
      writeFileSync(path.join(dir, 'stdout.jsonl'), stdout)
      writeFileSync(path.join(dir, 'stderr.txt'), stderr)
      if (inputError) reject(inputError)
      else resolve({ code: stopped ? null : code, stdout })
    })
    child.stdin.end(input)
  })
}

const lines = (stdout: string) =>
  stdout.split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line) as Record<string, unknown>]
    } catch {
      return []
    }
  })

/** `claude` on the PATH, or on Windows the WinGet package's, which the installer does not put there. */
function claudePath(): string {
  const packages = path.join(process.env.LOCALAPPDATA ?? '', 'Microsoft', 'WinGet', 'Packages')
  if (process.platform === 'win32' && existsSync(packages)) {
    const folder = readdirSync(packages).find((name) => name.startsWith('Anthropic.ClaudeCode_'))
    if (folder) return path.join(packages, folder, 'claude.exe')
  }
  return 'claude'
}

/** Claude Code with only the doop MCP server, as desktop/src-tauri/src/claude.rs runs it; `system` replaces its own
 *  system prompt (the Doop Agent's), otherwise it keeps Claude Code's. */
async function runClaude(
  ctx: RunContext,
  { model, url, token, prompt, system, effort }: ClaudeRun,
): Promise<RunOutput> {
  const config = path.join(ctx.dir, 'mcp.json')
  const settings = path.join(ctx.dir, 'settings.json')
  writeFileSync(
    config,
    JSON.stringify({ mcpServers: { doop: { type: 'http', url, headers: { Authorization: `Bearer ${token}` } } } }),
  )
  writeFileSync(settings, JSON.stringify({ disableAllHooks: true }))
  const args = [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--setting-sources',
    '',
    '--strict-mcp-config',
    '--tools',
    '',
    '--allowedTools',
    'mcp__doop__*',
    '--permission-mode',
    'dontAsk',
    '--disable-slash-commands',
    /* Claude in Chrome comes as an MCP server of its own whatever --strict-mcp-config says, and an agent that sees
       its browser tools may reach for them (blocked, it then asks for a permission no one can give) */
    '--no-chrome',
    '--settings',
    settings,
    '--mcp-config',
    config,
    '--model',
    model,
  ]
  if (system !== undefined) {
    writeFileSync(path.join(ctx.dir, 'system.md'), system)
    args.push('--system-prompt-file', path.join(ctx.dir, 'system.md'))
  }
  if (effort) args.push('--effort', effort)
  const { code, stdout } = await runCommand(claudePath(), args, { dir: ctx.dir, signal: ctx.signal, input: prompt })
  const result = lines(stdout).find((event) => event.type === 'result')
  if (code === null) return { ok: false, failure: 'stopped at the time limit' }
  if (!result) return { ok: false, failure: `claude exited ${code} without a result` }
  return {
    ok: result.is_error !== true,
    failure: result.is_error === true ? String(result.result ?? result.subtype) : undefined,
    text: typeof result.result === 'string' ? result.result : undefined,
    costUsd: typeof result.total_cost_usd === 'number' ? result.total_cost_usd : undefined,
  }
}

interface ClaudeRun {
  model: string
  url: string
  token: string
  prompt: string
  system?: string
  effort?: string
}

const claude = (id: string, label: string, model: string): Agent => ({
  id,
  label,
  run: (ctx) => runClaude(ctx, { model, url: `${ctx.mcp}/mcp`, token: ctx.key, prompt: ctx.prompt }),
})

/** Codex with no user config (its other MCP servers, plugins and hooks stay out) and its own tools switched off;
 *  its ChatGPT sign-in is read from CODEX_HOME as usual. */
const codex = (model: string): Agent => ({
  id: 'codex',
  label: `Codex ${model}`,
  async run(ctx) {
    const off = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'browser_use', 'in_app_browser', 'computer_use']
    const args = [
      'exec',
      '--json',
      '--ephemeral',
      '--skip-git-repo-check',
      '--ignore-user-config',
      '--sandbox',
      'read-only',
      '-m',
      model,
      ...['image_generation', 'hooks', 'multi_agent', ...off].flatMap((feature) => ['--disable', feature]),
      '-c',
      'web_search="disabled"',
      '-c',
      `mcp_servers.doop.url="${ctx.mcp}/mcp"`,
      '-c',
      'mcp_servers.doop.bearer_token_env_var="DOOP_AGENT_EVAL_KEY"',
      /* the tools that say they rewrite or delete (set_frame_html, delete_component) wait for an approval a
         headless run cannot give, and are cancelled: approved, as a person at the prompt would */
      '-c',
      'mcp_servers.doop.default_tools_approval_mode="approve"',
      '-',
    ]
    /* through a shell on Windows, where an npm install is a .cmd launcher */
    const { code, stdout } = await runCommand('codex', args, {
      dir: ctx.dir,
      signal: ctx.signal,
      input: ctx.prompt,
      env: { DOOP_AGENT_EVAL_KEY: ctx.key },
      shell: true,
    })
    if (code === null) return { ok: false, failure: 'stopped at the time limit' }
    const failed = lines(stdout).find((event) => event.type === 'turn.failed' || event.type === 'error')
    return code === 0 && !failed
      ? { ok: true }
      : { ok: false, failure: failed ? JSON.stringify(failed).slice(0, 300) : `codex exited ${code}` }
  },
})

/** Where agy keeps the schemas of the doop server's tools: it loads MCP tools lazily, naming them to the model and
 *  leaving each one's schema in a file here for the agent to read before it calls the tool (all of doop's tools
 *  loaded eagerly overrun agy's prompt budget, and it drops some). */
const AGY_DOOP_SCHEMAS = path.join(homedir(), '.gemini', 'antigravity-cli', 'mcp', 'doop')

/** Antigravity's CLI (`agy`) on the person's Google sign-in, with the doop MCP server from the run folder's
 *  workspace config (.agents/mcp_config.json), so the person's own agy setup is not written to. It runs as a custom
 *  agent of that folder whose only tool of agy's own is read_file, for the schemas above, and the session's
 *  permissions let it read nothing outside the run folder but them and the long tool results agy keeps in the
 *  conversation's own folder (an image, a long frame), which it may always read; the default agent would be offered
 *  some sixty tools (shell, files, browser, web search). Every agent also keeps agy's MCP plumbing (call_mcp_tool,
 *  list_resources, read_resource) and manage_task. A custom agent's body is its whole system prompt, so this one
 *  runs on the model's bare instructions, not Antigravity's. agy has no flag to leave out its global MCP servers
 *  (~/.gemini/config/mcp_config.json): that file must list none. */
const antigravity = (model: string): Agent => ({
  id: 'antigravity',
  label: `Antigravity ${model}`,
  async run(ctx) {
    const agents = path.join(ctx.dir, 'work', '.agents')
    mkdirSync(path.join(agents, 'agents'), { recursive: true })
    writeFileSync(
      path.join(agents, 'mcp_config.json'),
      JSON.stringify({
        mcpServers: { doop: { serverUrl: `${ctx.mcp}/mcp`, headers: { Authorization: `Bearer ${ctx.key}` } } },
      }),
    )
    writeFileSync(
      path.join(agents, 'agents', 'doop-eval.md'),
      '---\nname: doop-eval\ndescription: Works on a Doop canvas through the doop MCP server.\ntools: [read_file]\n---\n',
    )
    /* for this session only (--settings is never saved): the default mode, where reading outside the workspace asks
       first, and a headless run turns down what it cannot ask; MCP tools ask first too, so the doop ones are allowed */
    const settings = { agentMode: '', permissions: { allow: ['mcp(doop/*)', `read_file(${AGY_DOOP_SCHEMAS})`] } }
    const args = [
      '--output-format',
      'stream-json',
      '--agent',
      'doop-eval',
      '--model',
      model,
      '--disable-slash-commands',
      '--settings',
      JSON.stringify(settings),
      '-p',
      ctx.prompt,
    ]
    const { code, stdout } = await runCommand('agy', args, { dir: ctx.dir, signal: ctx.signal, input: '' })
    if (code === null) return { ok: false, failure: 'stopped at the time limit' }
    const result = lines(stdout).find((event) => event.event === 'result')?.result as
      | Record<string, unknown>
      | undefined
    if (!result) return { ok: false, failure: `agy exited ${code} without a result` }
    return result.status === 'SUCCESS'
      ? { ok: true, text: typeof result.response === 'string' ? result.response : undefined }
      : { ok: false, failure: String(result.error ?? result.status) }
  },
})

/** The Doop Agent on a Claude Plan: the eval account's Plan is switched on with `model`, the run plays the desktop. */
const doopAgent = (model: string, effort: string): Agent => ({
  id: 'doop-agent',
  label: `Doop Agent (Claude Plan, ${model})`,
  async run(ctx) {
    await ctx.api('PUT', '/api/local-agent', { enabled: true, model, effort })
    const deviceId = randomUUID()
    await ctx.api('POST', '/api/canvases/' + ctx.canvasId + '/cards', {
      title: ctx.prompt,
      runner: { provider: 'claude-local' },
    })
    type Job = { id: string; token: string; model: string; effort?: string; prompt: string; system: string }
    const poll = () => ctx.api<{ job: Job | null }>('POST', '/api/local-agent/poll', { deviceId })
    let job: Job | null = null
    for (let tries = 0; !job; tries++) {
      if (tries > 40) return { ok: false, failure: 'no job came for the card' }
      job = (await poll()).job
      if (!job) await delay(3000, undefined, { signal: ctx.signal })
    }
    /* the relay counts a run as lost after 45 s without a poll */
    const beat = setInterval(() => void poll().catch(() => undefined), 3000)
    try {
      const output = await runClaude(ctx, {
        model: job.model,
        effort: job.effort,
        url: `${ctx.mcp}/local-agent/mcp/${job.id}`,
        token: job.token,
        prompt: job.prompt,
        system: job.system,
      })
      await ctx.api('POST', `/api/local-agent/finish/${job.id}`, {
        deviceId,
        success: output.ok,
        text: (output.failure ?? output.text ?? '').slice(0, 100_000),
      })
      return output
    } finally {
      clearInterval(beat)
    }
  },
})

/** Every agent the eval knows, in table order. */
export const AGENTS: Agent[] = [
  claude('opus', 'Claude Code Opus 5.5', 'claude-opus-5-5'),
  claude('sonnet', 'Claude Code Sonnet 5', 'claude-sonnet-5'),
  claude('haiku', 'Claude Code Haiku 4.5', 'claude-haiku-4-5-20251001'),
  /* the subscription's default model */
  antigravity('gemini-4-neon-high'),
  codex('gpt-6.2-sol'),
  doopAgent('claude-opus-5-5', 'medium'),
]

/** Where runs are kept: outside the repo, one folder per eval. */
export const RUNS = path.join(homedir(), '.doop-agent-eval')
