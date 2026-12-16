import { env } from '../env.ts'
import { rateLimiter } from '../rateLimit.ts'

/* Per-connecting-user rate limits, each overridable by environment variable
   for self-hosted instances that want a looser cap (see .env.example). The
   defaults are the conservative values that suit the hosted service. */
export const UPLOADS_PER_MIN = env.MCP_UPLOADS_PER_MIN

export const uploads = rateLimiter({ limit: UPLOADS_PER_MIN, windowMs: 60_000 })

/* photo search burns the shared Pexels quota (200 req/hour on the free tier) */
export const searches = rateLimiter({ limit: env.MCP_SEARCHES_PER_MIN, windowMs: 60_000 })

/* generation spends the payer's subscription quota or money — keep a burst
   of retries from draining it */
export const generations = rateLimiter({ limit: env.MCP_GENERATIONS_PER_MIN, windowMs: 60_000 })

/* importing writes a potentially large HTML frame, so keep it at the same
   conservative per-user rate as the browser UI's import endpoint */
export const imports = rateLimiter({ limit: env.MCP_IMPORTS_PER_MIN, windowMs: 60_000 })
