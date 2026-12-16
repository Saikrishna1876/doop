/* The bench's scenarios: what people and agents wait on, timed against a real server over HTTP,
   WebSocket and MCP, the way the browser and agents reach it. Each runs a few warm-up rounds first
   (unrecorded), then enough rounds for a steady median and p95. */
import WebSocket from 'ws'
import { Client, type Server } from '../../tests/harness.ts'
import { BENCH_PASSWORD, type Seed } from './seed.ts'
import { mcpCall, memory, serverCpu, signedIn, type Row } from './server.ts'

const AGENT = 'Bench Agent'
/** unrecorded rounds first, so the first timed one is not also the first run of that code */
const WARM_UP = 3
const ROUNDS = 30
/** rounds of the quick scenarios (tens of ms each), for a steadier CPU figure */
const QUICK_ROUNDS = 60
/** probe canvases the cold opens use up, warm-up included */
export const PROBES = WARM_UP + ROUNDS

interface InitFrame {
  id: string
  html?: string
}

interface Room {
  ws: WebSocket
  frames: InitFrame[]
}

/** Join a canvas's room as the editor does, resolving on its first full state (`init`). */
function join(server: Server, client: Client, canvasId: string): Promise<Room> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { Cookie: client.header() } })
    const timer = setTimeout(() => {
      ws.terminate()
      reject(new Error(`no init from ${canvasId} within 60 s`))
    }, 60_000)
    ws.on('open', () =>
      ws.send(
        JSON.stringify({
          type: 'join',
          canvasId,
          clientId: `bench-${Math.random().toString(36).slice(2)}`,
          name: 'bench',
          kind: 'user',
          pagesOnDemand: true,
          composesFrames: true,
        }),
      ),
    )
    const onMessage = (data: WebSocket.RawData) => {
      const text = String(data)
      if (!text.startsWith('{"type":"init"')) return
      clearTimeout(timer)
      ws.off('message', onMessage)
      const init = JSON.parse(text) as { canvas: { frames: InitFrame[] } }
      resolve({ ws, frames: init.canvas.frames })
    }
    ws.on('message', onMessage)
    ws.on('close', (code) => {
      clearTimeout(timer)
      reject(new Error(`room closed on ${canvasId}: ${code}`))
    })
    ws.on('error', () => {})
  })
}

function leave(room: Room): Promise<void> {
  return new Promise((resolve) => {
    room.ws.removeAllListeners('close')
    room.ws.once('close', () => resolve())
    room.ws.close()
  })
}

/** Open a canvas as the editor does: its room's first full state, and the canvas's fonts beside it. */
async function open(server: Server, client: Client, canvasId: string): Promise<{ ms: number; room: Room }> {
  const started = performance.now()
  const [fonts, room] = await Promise.all([
    client.get(`/api/canvases/${canvasId}/fonts`),
    join(server, client, canvasId),
  ])
  if (!fonts.ok) throw new Error(`fonts of ${canvasId}: ${fonts.status}`)
  await fonts.arrayBuffer()
  return { ms: performance.now() - started, room }
}

/** Let the server's queued writes land and collect its heap, so a scenario pays for neither the
 *  writes nor the garbage of the one before; run `warmUp` unrecorded rounds, then time `rounds`
 *  rounds, with the server CPU time they took between them. A round that returns a number timed
 *  itself (the part of it a person waits on), and that is its value instead. */
async function measure(
  server: Server,
  env: Record<string, string>,
  rounds: number,
  round: (i: number) => Promise<number | void>,
  warmUp = WARM_UP,
): Promise<{ values: number[]; cpu: number }> {
  await server.settleWrites()
  await memory(env)
  for (let i = 0; i < warmUp; i++) await round(-1 - i)
  const cpuBefore = await serverCpu(env)
  const values: number[] = []
  for (let i = 0; i < rounds; i++) {
    const started = performance.now()
    const own = await round(i)
    values.push(typeof own === 'number' ? own : performance.now() - started)
  }
  return { values, cpu: ((await serverCpu(env)) - cpuBefore) / rounds }
}

export async function scenarios(server: Server, env: Record<string, string>, seed: Seed): Promise<Row[]> {
  const person = await signedIn(server, 'sign-in', { email: seed.email, password: BENCH_PASSWORD })
  const rows: Row[] = []
  const row = async (name: string, rounds: number, round: (i: number) => Promise<number | void>, warmUp?: number) => {
    rows.push({ name, unit: 'ms', ...(await measure(server, env, rounds, round, warmUp)) })
  }
  /* the open alone is timed; closing the room afterwards is not (its server CPU still counts) */
  const visit = async (canvasId: string) => {
    const { ms, room } = await open(server, person, canvasId)
    await leave(room)
    return ms
  }

  /* cold: each probe canvas opened for the first time since boot; warm: the same ones again */
  const probes = [...seed.probes]
  const nextProbe = () => {
    const id = probes.shift()
    if (!id) throw new Error('out of probe canvases')
    return id
  }
  await row('cold open (60 frames)', ROUNDS, () => visit(nextProbe()))
  await row(`cold open, large (${seed.largeFrames} frames)`, seed.large.length, (i) => visit(seed.large[i]!), 0)
  await row('warm open', ROUNDS, (i) => visit(seed.probes[(i + seed.probes.length) % seed.probes.length]!))

  /* the same person in two tabs: one edits a frame, the other hears of it */
  const canvasId = seed.probes[0]!
  const editor = await join(server, person, canvasId)
  const viewer = await join(server, person, canvasId)
  const frame = editor.frames
    .filter((f) => f.html !== undefined)
    .sort((a, b) => Math.abs(a.html!.length - 6_000) - Math.abs(b.html!.length - 6_000))[0]
  if (!frame?.html) throw new Error('no frame with HTML on the opened page')
  const html = frame.html
  await row('edit reaches a second client', QUICK_ROUNDS, async (i) => {
    const heard = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        viewer.ws.off('message', onMessage)
        reject(new Error(`the second client never heard edit ${i} within 10 s`))
      }, 10_000)
      const onMessage = (data: WebSocket.RawData) => {
        const text = String(data)
        if (!text.startsWith('{"type":"frame:updated"') || !text.includes(frame.id)) return
        clearTimeout(timer)
        viewer.ws.off('message', onMessage)
        resolve()
      }
      viewer.ws.on('message', onMessage)
    })
    /* a failed save rejects below; this keeps the timer's rejection from going unhandled meanwhile */
    heard.catch(() => {})
    const saved = await person.patch(`/api/frames/${frame.id}`, {
      html: html.replace('</body>', `<p>edit ${i}</p></body>`),
    })
    if (!saved.ok) throw new Error(`edit failed: ${saved.status} ${await saved.text()}`)
    await heard
  })
  await leave(editor)
  await leave(viewer)

  const key = seed.agentKey
  await row('agent get_canvas', QUICK_ROUNDS, async () => {
    await mcpCall(server, key, 'get_canvas', { canvas_id: canvasId, agent_name: AGENT })
  })
  /* a component tool: the path that reads other canvases' access (libraries, sources) */
  await row('agent list_components', QUICK_ROUNDS, async () => {
    await mcpCall(server, key, 'list_components', { canvas_id: canvasId, agent_name: AGENT })
  })
  /* an agent's stream: create_frame (its own row), then eight append_frame_html calls into it */
  const STREAMS = 15
  const frameIds: string[] = []
  await row('agent create_frame', STREAMS, async (i) => {
    const made = await mcpCall(server, key, 'create_frame', {
      canvas_id: canvasId,
      name: `Streamed ${i}`,
      html: '',
      width: 1440,
      height: 1024,
      agent_name: AGENT,
    })
    const frameId = /"id":\s*"([^"]+)"/.exec(made)?.[1]
    if (!frameId) throw new Error(`create_frame gave no id: ${made.slice(0, 200)}`)
    frameIds.push(frameId)
  })
  const chunks: number[] = []
  const streams = await measure(server, env, STREAMS, async (stream) => {
    const frameId = frameIds[(stream + frameIds.length) % frameIds.length]!
    for (const [i, chunk] of streamChunks(stream).entries()) {
      const started = performance.now()
      await mcpCall(server, key, 'append_frame_html', {
        frame_id: frameId,
        html_chunk: chunk,
        ...(i === 0 ? { start: true } : {}),
        ...(i === 7 ? { done: true } : {}),
        agent_name: AGENT,
      })
      if (stream >= 0) chunks.push(performance.now() - started)
    }
  })
  /* a round is a whole stream: its CPU over its eight calls */
  rows.push({ name: 'agent append_frame_html (one chunk)', unit: 'ms', values: chunks, cpu: streams.cpu / 8 })

  await row('home list', QUICK_ROUNDS, async () => {
    const answers = await Promise.all([person.get('/api/canvases'), person.get('/api/workspaces')])
    for (const res of answers) {
      if (!res.ok) throw new Error(`home list: ${res.status}`)
      await res.arrayBuffer()
    }
  })

  /* a component's earlier revisions, as the editor's history and get_component ask for them: the first
     read on each probe canvas (the warm-up on the edited one) */
  const shown = (await (await person.get(`/api/canvases/${canvasId}`)).json()) as { components?: { id: string }[] }
  const componentId = shown.components?.[0]?.id
  if (!componentId) throw new Error('the probe canvas has no component')
  await row('component revisions (first read)', ROUNDS, async (i) => {
    const probe = i < 0 ? canvasId : seed.probes[1 + i]!
    const res = await person.get(`/api/canvases/${probe}/components/${componentId}/revisions`)
    if (!res.ok) throw new Error(`revisions of ${probe}: ${res.status}`)
    await res.arrayBuffer()
  })
  await row('home activity', QUICK_ROUNDS, async () => {
    const res = await person.get('/api/home/activity')
    if (!res.ok) throw new Error(`home activity: ${res.status}`)
    await res.arrayBuffer()
  })
  /* the Activity tab as it opens: a canvas's newest lines, read from the table */
  await row('activity tab', QUICK_ROUNDS, async (i) => {
    const probe = seed.probes[(i + seed.probes.length) % seed.probes.length]!
    const res = await person.get(`/api/canvases/${probe}/activity`)
    if (!res.ok) throw new Error(`activity of ${probe}: ${res.status}`)
    await res.arrayBuffer()
  })

  const end = await memory(env)
  rows.push({ name: 'heap at the end', unit: 'MB', values: [end.heap] })
  rows.push({ name: 'RSS at the end', unit: 'MB', values: [end.rss] })
  return rows
}

/** Eight sections of about 2 KB, the way an agent streams a page. */
function streamChunks(seed: number): string[] {
  const section = (i: number) =>
    `<section style="padding: 64px; display: grid; gap: 16px"><h2>Section ${i} of stream ${seed}</h2>${Array.from(
      { length: 6 },
      (_, j) =>
        `<p>Plans that grow with the team: every seat gets the canvas, the agents and the history, and billing follows what you use, paragraph ${j}.</p>`,
    ).join('')}</section>`
  return Array.from({ length: 8 }, (_, i) => {
    const head =
      i === 0
        ? '<!doctype html><html><head><style>body { margin: 0; font-family: Inter, sans-serif }</style></head><body>'
        : ''
    const tail = i === 7 ? '</body></html>' : ''
    return `${head}${section(i)}${tail}`
  })
}

/* ------------------------------------------------------------ the table */

function percentile(sorted: number[], p: number): number {
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? NaN
}

function format(value: number, unit: Row['unit']): string {
  const digits = unit === 'ms' && value < 100 ? 1 : 0
  return `${value.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits })} ${unit}`
}

/** One Markdown table: each scenario's rounds, median, p95 and server CPU per round. */
export function table(rows: Row[]): string {
  const lines = ['| scenario | n | median | p95 | server CPU |', '| --- | --: | --: | --: | --: |']
  for (const row of rows) {
    const sorted = [...row.values].sort((a, b) => a - b)
    const cpu = row.cpu === undefined ? '' : format(row.cpu, 'ms')
    lines.push(
      `| ${row.name} | ${sorted.length} | ${format(percentile(sorted, 0.5), row.unit)} | ${format(percentile(sorted, 0.95), row.unit)} | ${cpu} |`,
    )
  }
  return lines.join('\n')
}
