import { appendFileSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import process from 'node:process'
import { createInterface } from 'node:readline'

/* A stand-in for Paper's MCP server over stdio, for tests/paperImport.server.test.ts: the JSX
   files beside it are its artboards. Its tools answer as Paper's remote server
   did on 2026-12-07: a block naming the file, then the answer; a `fileId` is needed, since no
   file is open; JSX comes as a parenthesised expression. PAPER_PICTURE
   is the URL its designs load their picture from. */
const here = import.meta.dirname
const artboards = readdirSync(here)
  .filter((file) => file.endsWith('.jsx'))
  .map((file, index) => {
    const jsx = readFileSync(join(here, file), 'utf8').replaceAll('__PICTURE__', process.env.PAPER_PICTURE ?? '')
    const [, width, height] = /width: (\d+), height: (\d+)/.exec(jsx) ?? []
    return {
      id: `${index + 1}-0`,
      name: file.replace('.jsx', ''),
      width: Number(width),
      height: Number(height),
      worldX: index * 2000,
      worldY: 0,
      jsx,
    }
  })

/* PAPER_TWIN: a second artboard named as the first, as real files have */
if (process.env.PAPER_TWIN && artboards[0]) artboards.push({ ...artboards[0], id: '9-0', worldY: 1000 })

const FILE = { id: 'FILE1', name: 'Fixture' }
const TOKENS = [
  { name: '--color-accent', type: 'color', value: '#7C8CFF', description: 'The one accent' },
  { name: '--radius-card', type: 'radius', value: '16px' },
  { name: '--color-unused', type: 'color', value: '#FF00FF' },
]
const needsFile = (run) => (args) => (args.fileId === FILE.id ? run(args) : undefined)

const TOOLS = {
  list_resources: () =>
    JSON.stringify({
      resources: [
        { ...FILE, type: 'file' },
        { id: 'F', name: 'Projects', type: 'folder' },
      ],
    }),
  get_basic_info: needsFile(() =>
    JSON.stringify({
      fileName: FILE.name,
      pageName: 'Page 1',
      nodeCount: 120,
      artboards: artboards.map(({ jsx: _jsx, ...artboard }) => artboard),
    }),
  ),
  get_jsx: needsFile(({ nodeId, styles, fileId: _fileId, ...extra }) => {
    if (styles !== 'inline' || Object.keys(extra).length) return undefined
    // An artboard on another page, absent from get_basic_info and sized by its parent.
    if (nodeId === '4-0') return '(<div style={{ width: "100%", height: "100%" }}>Notes</div>)'
    const jsx = artboards.find((artboard) => artboard.id === nodeId)?.jsx
    return jsx === undefined ? undefined : `(\n${jsx}\n)`
  }),
  get_tokens: needsFile(() => JSON.stringify({ tokens: TOKENS })),
}

/** PAPER_LIMIT: how many get_jsx calls it answers before it says its limit is reached. */
let read = 0
const limit = Number(process.env.PAPER_LIMIT ?? Infinity)

export function answer(message) {
  if (message.method === 'initialize')
    return {
      protocolVersion: message.params.protocolVersion,
      capabilities: { tools: {} },
      serverInfo: { name: 'fake-paper', version: '0' },
    }
  if (message.method === 'tools/list')
    return { tools: Object.keys(TOOLS).map((name) => ({ name, inputSchema: { type: 'object' } })) }
  if (message.method === 'tools/call') {
    /* PAPER_LOG: a file that gets the name of every tool called, one a line */
    if (process.env.PAPER_LOG) appendFileSync(process.env.PAPER_LOG, `${message.params.name}\n`)
    if (message.params.name === 'get_jsx' && ++read > limit)
      return {
        isError: true,
        content: [
          { type: 'text', text: JSON.stringify({ file: FILE, contentHash: { tokens: 'h1' } }) },
          { type: 'text', text: 'Weekly MCP limit reached.' },
        ],
      }
    const text = TOOLS[message.params.name]?.(message.params.arguments ?? {})
    if (text !== undefined)
      return {
        content: [
          { type: 'text', text: JSON.stringify({ file: FILE, contentHash: { tokens: 'h1' } }) },
          { type: 'text', text },
        ],
      }
    const why = message.params.arguments?.fileId
      ? 'not found'
      : `${message.params.name} needs a fileId on Paper's remote MCP server, since no file is open by default.`
    return { isError: true, content: [{ type: 'text', text: why }] }
  }
  return {}
}

if (import.meta.main)
  createInterface({ input: process.stdin }).on('line', (line) => {
    const message = JSON.parse(line)
    if (message.id === undefined) return
    process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: answer(message) })}\n`)
  })
