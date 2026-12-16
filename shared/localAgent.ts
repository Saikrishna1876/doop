/**
 * The Claude Code run on the user's own desktop. Claude Code has no model
 * list to ask for, but `--model` takes an alias that always resolves to the
 * newest model the installed CLI knows, so the menu is the aliases: it stays
 * current with no network call and no desktop release. A full id can still be
 * typed to pin one. Keep the shape rule in sync with `valid_model` in
 * desktop/src-tauri/src/claude.rs, which checks it again before the id
 * becomes a CLI argument.
 */
export const CLAUDE_MODEL_ALIASES = ['default', 'fable', 'opus', 'sonnet', 'haiku'] as const
export type ClaudeModelAlias = (typeof CLAUDE_MODEL_ALIASES)[number]

/** A pinned model: shaped like an Anthropic model id. */
const CLAUDE_MODEL_ID = /^claude-[a-z0-9][a-z0-9.-]{0,98}$/

/** An alias, or a pinned `claude-*` id. */
export type ClaudeModel = string

export const DEFAULT_CLAUDE_MODEL: ClaudeModelAlias = 'opus'

export function isClaudeModel(value: unknown): value is ClaudeModel {
  return (
    typeof value === 'string' && (CLAUDE_MODEL_ALIASES.some((alias) => alias === value) || CLAUDE_MODEL_ID.test(value))
  )
}

export const CLAUDE_MODELS: { id: ClaudeModelAlias; name: string; blurb: string }[] = [
  { id: 'fable', name: 'Fable', blurb: 'The newest Fable your Claude Code knows — for the hardest, longest tasks.' },
  { id: 'opus', name: 'Opus', blurb: 'The newest Opus — for complex layouts and demanding design or coding work.' },
  { id: 'sonnet', name: 'Sonnet', blurb: 'The newest Sonnet — a balanced default for everyday design work.' },
  { id: 'haiku', name: 'Haiku', blurb: 'The newest Haiku — for quick edits and straightforward tasks.' },
  { id: 'default', name: 'Claude Code default', blurb: 'Whatever model your Claude Code is set to.' },
]

/** A stored preference as it will run: an alias or pinned id as is, anything
 *  older or unknown on the default. Ids saved before the aliases keep working. */
export function normalizeClaudeModel(model: unknown): ClaudeModel {
  return isClaudeModel(model) ? model : DEFAULT_CLAUDE_MODEL
}

/** `claude --effort`: how hard it thinks per turn; unset leaves the CLI's own
 *  setting. Mirrored by `valid_effort` in claude.rs. */
export const CLAUDE_EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type ClaudeEffort = (typeof CLAUDE_EFFORTS)[number]

export const CLAUDE_EFFORT_OPTIONS: { id: ClaudeEffort; name: string; blurb: string }[] = [
  { id: 'low', name: 'Low', blurb: 'Fastest — fine for small, mechanical edits' },
  { id: 'medium', name: 'Medium', blurb: 'A good everyday setting for design work' },
  { id: 'high', name: 'High', blurb: 'More thinking per turn — for layouts that have to be right' },
  { id: 'xhigh', name: 'Extra high', blurb: 'Deeper still; slower turns' },
  { id: 'max', name: 'Max', blurb: 'All the thinking it can do, and the slowest turns' },
]

/** What a user who never saved a preference runs on. */
export const DEFAULT_CLAUDE_EFFORT: ClaudeEffort = 'medium'

export function isClaudeEffort(value: unknown): value is ClaudeEffort {
  return CLAUDE_EFFORTS.some((effort) => effort === value)
}

/**
 * Coding-agent CLIs the desktop app runs tasks on over the Agent Client
 * Protocol (desktop/src-tauri/src/cli_agents.rs), beside the Claude Plan.
 * Each is a connection of its own (`CliAgentProvider`), on this person's
 * computer, with the providers and logins that CLI is set up with.
 */
export const CLI_AGENTS = ['opencode'] as const
export type CliAgentId = (typeof CLI_AGENTS)[number]
export type CliAgentProvider = `${CliAgentId}-local`

export const CLI_AGENT_NAMES: Record<CliAgentId, string> = { opencode: 'OpenCode' }

export function isCliAgentId(value: unknown): value is CliAgentId {
  return CLI_AGENTS.some((agent) => agent === value)
}

export function cliAgentProvider(agent: CliAgentId): CliAgentProvider {
  return `${agent}-local`
}

export const CLI_AGENT_PROVIDERS: readonly CliAgentProvider[] = CLI_AGENTS.map(cliAgentProvider)

/** The CLI agent a connection names, or nothing for any other connection. */
export function cliAgentOf(provider: unknown): CliAgentId | undefined {
  return CLI_AGENTS.find((agent) => cliAgentProvider(agent) === provider)
}

/** What runs a job on the desktop: Claude Code, or one of the CLI agents. */
export type LocalAgentKind = 'claude' | CliAgentId

/** A connection carried out by the person's desktop app: the Claude Plan or a CLI agent. */
export type LocalProvider = 'claude-local' | CliAgentProvider

export function isLocalProvider(provider: unknown): provider is LocalProvider {
  return localAgentKindOf(provider) !== undefined
}

export function localAgentKindOf(provider: unknown): LocalAgentKind | undefined {
  return provider === 'claude-local' ? 'claude' : cliAgentOf(provider)
}

/** "Whatever the CLI is set to": no model is named to it. */
export const CLI_DEFAULT_MODEL = 'default'
export const MAX_CLI_MODELS = 400

/** `provider/model` as the CLI lists it. Mirrored by `valid_model` in cli_agents.rs. */
const CLI_MODEL_ID = /^[A-Za-z0-9][A-Za-z0-9._:@/+-]{0,199}$/

export function isCliModel(value: unknown): value is string {
  return typeof value === 'string' && (value === CLI_DEFAULT_MODEL || CLI_MODEL_ID.test(value))
}

/** A CLI agent as its person set it up: on or off, the model its tasks run
 *  on, and the models its CLI listed when the desktop last asked it (the menu
 *  every browser of theirs picks from). */
export interface CliAgentPreference {
  enabled: boolean
  model: string
  models: string[]
}

export const NO_CLI_AGENT: CliAgentPreference = { enabled: false, model: CLI_DEFAULT_MODEL, models: [] }

/** A CLI model's name on a menu: the id without its provider, which the
 *  blurb names. */
export function cliModelOption(id: string): { id: string; name: string; blurb: string } {
  const slash = id.indexOf('/')
  return slash < 0 ? { id, name: id, blurb: '' } : { id, name: id.slice(slash + 1), blurb: id.slice(0, slash) }
}

export interface LocalAgentPreference {
  enabled: boolean
  model: ClaudeModel
  /** unset = the CLI's own effort setting */
  effort?: ClaudeEffort
}

export interface LocalAgentJob {
  id: string
  /** what runs it; absent is Claude Code, the only one before CLI agents */
  agent?: LocalAgentKind
  token: string
  prompt: string
  system: string
  /** an alias or pinned id for Claude Code, `provider/model` or `default` for a CLI agent */
  model: string
  effort?: ClaudeEffort
  maxTurns: number
}

export interface LocalAgentResult {
  success: boolean
  text: string
  /** the run stopped at its turn limit (Claude Code's `error_max_turns`),
   *  not on an error: its work is judged like any run the cap stopped */
  limitReached?: boolean
  /** Doop's relay worded this failure itself (the desktop went away, a
   *  worker was down), so it is shown as it is, not quoted as the model's */
  fromDoop?: boolean
}
