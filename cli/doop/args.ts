import { parseArgs } from 'node:util'
import { OPTIONS, type Flags } from './context.ts'

type OptionName = keyof typeof OPTIONS

/** The option an argument names (`--out`, `--out=x`, `-o`), if any. */
function optionNamed(arg: string): OptionName | undefined {
  if (arg.startsWith('--')) {
    const name = arg.slice(2).split('=')[0] ?? ''
    return Object.hasOwn(OPTIONS, name) ? (name as OptionName) : undefined
  }
  return (Object.keys(OPTIONS) as OptionName[]).find((name) => {
    const option = OPTIONS[name]
    return 'short' in option && arg === `-${option.short}`
  })
}

/** How an option is spelled: `--` and a lowercase name (`--out`, `--no-browser`, `--out=x`). */
const LONG_OPTION = /^--[a-z][a-z-]*(=|$)/

/**
 * Canvas, frame and component ids are nanoids, and one in 64 starts with `-` (one in 4096 with
 * `--`): `parseArgs` reads such an id as options (`doop link -Ab3…` is "Unknown option '-A'",
 * `--canvas -Ab3…` an ambiguous value). So before it reads the line, a value is joined to its
 * option (`--canvas=-Ab3…`) and every positional goes after `--`, where nothing is an option. An
 * argument is an option only when it is spelled like one: a long option (`LONG_OPTION`, refused
 * when unknown) or a single letter (`-o`, `-x`). Anything else that starts with a dash, such as
 * `-Ab3…` or `--Ab3…`, is a positional.
 */
function separated(argv: string[]): string[] {
  const options: string[] = []
  const positionals: string[] = []
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]!
    if (arg === '--') {
      positionals.push(...argv.slice(index + 1))
      break
    }
    const name = optionNamed(arg)
    if (name && OPTIONS[name].type === 'string' && !arg.includes('=')) {
      const value = argv[index + 1]
      /* a long option where the value should be is the value left out */
      if (value === undefined || LONG_OPTION.test(value)) throw new Error(`--${name} takes a value`)
      options.push(`--${name}=${value}`)
      index++
    } else if (name || LONG_OPTION.test(arg) || /^-.$/.test(arg)) options.push(arg)
    else positionals.push(arg)
  }
  return [...options, '--', ...positionals]
}

export function parseCommandLine(argv: string[]): { flags: Flags; positionals: string[] } {
  const { values, positionals } = parseArgs({
    args: separated(argv),
    options: OPTIONS,
    allowPositionals: true,
    strict: true,
  })
  return { flags: values, positionals }
}
