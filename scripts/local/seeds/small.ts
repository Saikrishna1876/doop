/* The default seed of `bun run local up`: one canvas with a few plain frames, opened by the sign-in link. A seed
   for a particular check starts as a copy of this file (anywhere, passed as `--seed <file>`): it gets the first
   account's signed-in API and returns the path the link should land on. */
import type { SeedApi } from '../index.ts'

const page = (body: string, style = '') => `<!doctype html><html><head><style>
*{margin:0;box-sizing:border-box}
body{font-family:system-ui,sans-serif;background:#fff;color:#111;padding:40px;height:100vh}
${style}
</style></head><body>${body}</body></html>`

const FRAMES = [
  {
    name: 'Landing',
    width: 1280,
    height: 800,
    html: page(
      '<p class="eyebrow">Local test</p><h1>A canvas to try a change on.</h1><p>Edit this text, move the frame, draw over it.</p><button>Primary action</button>',
      '.eyebrow{color:#0177d3;font-size:13px;margin-bottom:16px}h1{font-size:56px;max-width:12em}p{margin-top:16px;font-size:18px;color:#5f5e5b}button{margin-top:32px;padding:14px 24px;border:0;border-radius:8px;background:#111;color:#fff;font-size:15px}',
    ),
  },
  {
    name: 'Card',
    width: 420,
    height: 520,
    html: page(
      '<div class="card"><h2>Pro</h2><p class="price">$24<span>/month</span></p><ul><li>Unlimited canvases</li><li>Agents</li><li>Exports</li></ul></div>',
      'body{display:grid;place-items:center;background:#f5f5f5}.card{background:#fff;border-radius:16px;padding:32px;width:320px;box-shadow:0 8px 24px rgba(0,0,0,.08)}.price{font-size:40px;margin:12px 0}.price span{font-size:14px;color:#9c9b99}li{padding:8px 0;border-top:1px solid #ececec;list-style:none}',
    ),
  },
  {
    name: 'Mobile',
    width: 390,
    height: 844,
    html: page(
      '<h2>Inbox</h2><div class="row">Design review at 3pm</div><div class="row">New comment on Landing</div><div class="row">Export finished</div>',
      'h2{font-size:28px;margin-bottom:16px}.row{padding:16px 0;border-bottom:1px solid #ececec}',
    ),
  },
]

export default async function seed({ api }: SeedApi): Promise<{ open: string }> {
  const canvas = await api<{ id: string }>('POST', '/api/canvases', { name: 'Local test' })
  let x = 0
  for (const frame of FRAMES) {
    await api('POST', `/api/canvases/${canvas.id}/frames`, { ...frame, x, y: 0 })
    x += frame.width + 80
  }
  return { open: `/c/${canvas.id}` }
}
