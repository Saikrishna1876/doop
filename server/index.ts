import { env } from './env.ts'
import { hydrateLibraries } from './componentLibrary.ts'
import { SIGN_IN_PATH } from '../shared/signInPath.ts'
import type { LocaleConfig } from '../shared/locales.ts'
import { FIRST_CANVAS_PATH, SIGNUP_PARAM, parseSignupMethod } from '../shared/firstCanvas.ts'
import { localAgentRouter, handleLocalAgentMcp } from './localAgent.ts'
import { handleGeminiCloudMcp } from './geminiCloudMcp.ts'
import { analyticsConfig } from './analytics.ts'
import http from 'node:http'
import express from 'express'
import { emptyBodyByDefault, routeErrorAnswer } from './http.ts'
import { eq } from 'drizzle-orm'
import { toNodeHandler, fromNodeHeaders } from 'better-auth/node'
import { WebSocketServer } from 'ws'
import { store } from './store.ts'
import * as actions from './actions.ts'
import { liveActivitiesRouter, logLiveActivityRequests, startLiveActivityDelivery } from './liveActivities.ts'
import { onCanvasEvent } from './events.ts'
import * as imageDescriptions from './imageDescriptions.ts'
import * as commentNotifications from './commentNotifications.ts'
import { notificationsRouter } from './notifications.ts'
import * as webhooks from './webhooks.ts'
import { webhooksRouter } from './webhookRoutes.ts'
import { fontsRouter } from './fontRoutes.ts'
import { hydrateFonts } from './fonts.ts'
import { firstCanvasOf } from './canvasRows.ts'
import { auth, initAuth, syncAdmins, loginProvidersConfig } from './auth.ts'
import { getInstanceSettings, hydrateInstanceSettings, loginPolicy } from './instanceSettings.ts'
import { adminRouter } from './admin.ts'
import { communityRouter } from './community.ts'
import { automationsRouter, startScheduler } from './automations.ts'
import { startMcpTokenPrune } from './mcpTokens.ts'
import { legacyOAuthRequest, OAuthRequestError } from './mcpOAuth.ts'
import { integrationsRouter, relayDesktopCallback } from './integrations.ts'
import { extensions } from './extensions.ts'
import * as workspaces from './workspaces.ts'
import * as folders from './folders.ts'
import { folderRouter } from './folderRoutes.ts'
import { startStallWatchdog } from './stallWatchdog.ts'
import { startMemoryLog } from './memoryLog.ts'
import { beginOperation, endOperation, withinOperation } from './workBudget.ts'
import { openTransaction, outsideOperation } from './journal.ts'
import * as billing from './billing.ts'
import { closeDb, db, initDb } from './db/index.ts'
import { resealSecrets } from './secretBackfill.ts'
import { encryptionConfigured } from './secretBox.ts'
import * as authSchema from './db/auth-schema.ts'
import * as persist from './db/persist.ts'
import { mountAgentApi } from './agentApi.ts'
import { reportError } from './errorReports.ts'
import { reconcileAssetRefs } from './assets.ts'
import * as ingest from './ingest.ts'
import { mountEditorPublicRoutes, mountEditorSessionRoutes } from './editorConnect.ts'
import { mountCliPublicRoutes, mountCliSessionRoutes } from './cliConnect.ts'
import * as backgrounds from './backgrounds.ts'
import { seed } from './seed.ts'
import { serverTierInfo } from './agentModel.ts'
import { serverImageGenEnabled } from './imageGen.ts'
import { customProvidersRouter, modelAccountsRouter } from './routes/modelAccounts.ts'
import { hydrateCustomAgents } from './customAgents.ts'
import { customAgentsRouter } from './customAgentRoutes.ts'
import { hydrateSkills } from './skills.ts'
import { skillsRouter } from './skillRoutes.ts'
import { isImportWriteFailure, wireCanvasWrites } from './canvasWrites.ts'
import * as userEvents from './userEvents.ts'
import { composedHtml } from './frameCompose.ts'
import { storesCompactly } from './frameRest.ts'
import { COMPOSES_HEADER } from '../shared/frameCompose.ts'
import { broadcast, send } from './realtime/delivery.ts'
import {
  refreshRoomRoles,
  recheckOpenAccess,
  ACCESS_RECHECK_MS,
  sharingClosed,
  invalidateWorkspaceAccess,
} from './realtime/access.ts'
import { openRooms, room } from './realtime/rooms.ts'
import { agentPresences, agentTouch } from './realtime/presence.ts'
import { mountHealthRoutes } from './routes/health.ts'
import { canvasOfPath } from './middleware/operation.ts'
import { mountDiagnosticsRoutes } from './routes/diagnostics.ts'
import { mountRelayRoutes } from './routes/relay.ts'
import { mountAssetsRoutes } from './routes/assets.ts'
import {
  undoRequestWrites,
  undoRequest,
  accessNotSaved,
  workBudgetRefusal,
  canvasWriteRefusal,
} from './middleware/errors.ts'
import { withComposedFrames } from './middleware/frameComposition.ts'
import { mountMeRoutes } from './routes/me.ts'
import { mountMcpConsentRoutes } from './routes/mcpConsent.ts'
import { mountCanvasSettingsRoutes } from './routes/canvasSettings.ts'
import { mountAgentSettingsRoutes } from './routes/agentSettings.ts'
import { mountAgentKeysRoutes } from './routes/agentKeys.ts'
import { mountCanvasesRoutes } from './routes/canvases.ts'
import { mountCanvasMembersRoutes } from './routes/canvasMembers.ts'
import { mountSyncRoutes } from './routes/sync.ts'
import { mountGithubRoutes } from './routes/github.ts'
import { mountDesignTokensRoutes } from './routes/designTokens.ts'
import { mountUploadsRoutes } from './routes/uploads.ts'
import { mountPagesRoutes } from './routes/pages.ts'
import { mountFramesRoutes } from './routes/frames.ts'
import { mountComponentsRoutes } from './routes/components.ts'
import { mountCommentsRoutes } from './routes/comments.ts'
import { mountImportsRoutes } from './routes/imports.ts'
import { mountCardsRoutes } from './routes/cards.ts'
import { mountExportsRoutes } from './routes/exports.ts'
import { mountMcpRoutes } from './routes/mcp.ts'
import { mountStaticRoutes } from './routes/static.ts'
import { attachRealtime } from './realtime/server.ts'

const PORT = env.PORT

const HOST = env.HOST

/* boot: connect the DB, hydrate memory, import pre-DB store.json once */
await initDb()

await backgrounds.initBackgrounds()

initAuth()

await syncAdmins()

// ADMIN_EMAILS -> user.role, for accounts that already exist
await hydrateCustomAgents()

// before the logs: an interrupted claim is told apart by its agent's name
await hydrateSkills()

let data = await persist.hydrate()

if (data.canvases.length === 0 && (await persist.importLegacyJson())) {
  data = await persist.hydrate()
}

store.init(data.canvases)

await workspaces.hydrateWorkspaces()

// before the first request: canvasRole reads membership
await folders.hydrateFolders()

// and folders and groups
await hydrateInstanceSettings()

// the sign-in policy, read on every signup
await webhooks.hydrateWebhooks()

await hydrateFonts()

// before the first request: frame writes add the faces they use
await hydrateLibraries()

// and the workspace library components they name
billing.reportBillingConfig()

/* before any canvas's tasks are read: what the last process left half done ends visibly */
await persist.settleInterruptedWork()

actions.hydrateLogs(data)

/* a canvas's tasks and feedback are read when it opens, and let go when it is left alone */
store.keepPerCanvas(actions.tasksKeeper)

seed()

/* Never-attempted queued cards get their first pickup after boot. Interrupted
   claimed cards were failed above, so they are excluded until a human
   explicitly retries them. */
{
  const pending = [...(await persist.canvasesWithWaitingCards())]
  pending.forEach((canvasId, i) => {
    setTimeout(
      () => {
        import('./resident.ts').then((r) => r.onFeedback(canvasId)).catch(() => {})
      },
      5_000 + i * 30_000,
    )
  })
  if (pending.length) console.log(`[resident] ${pending.length} canvas(es) with new queued cards — starting after boot`)
}

/* asset bookkeeping (no deletion): every upload records its canvas, and
   asset_refs tracks which frames reference which assets — kept in sync on
   every durable frame write, rebuilt here from the stored frames. Nothing
   is ever deleted; asset_refs is the ledger any future cleanup would be
   built on. */
reconcileAssetRefs()
  .then((n) => n && console.log(`[assets] reconciled ${n} asset ref(s)`))
  .catch((e) => console.error('[assets] reconcile failed', e))

/* image descriptions for agents: recover the backlog and listen for new assets. */
void imageDescriptions.startImageDescriptions(broadcast)

/* One stray rejection must never take down the multiplayer server: Node's
   default is to exit, which turned a single aborted analytics upload into
   sitewide 502s (2026-08-20). Log loudly instead — a real bug shows up here
   as a stack trace, not an outage. */
process.on('unhandledRejection', (reason) => {
  reportError(reason, { where: 'process.unhandled_rejection', handled: false })
})

/* Shutdown (a deploy's SIGTERM): stop taking connections and requests, let the requests already
   running finish, write everything the server has waiting, and close the embedded database.
   SHUTDOWN_LIMIT_MS bounds the wait. The [shutdown] line reports pending writes, errors or timeouts. */
let shuttingDown = false

/* closes the doors once the HTTP and WebSocket servers exist (set where they are made) */
let stopIntake = () => {}

/* the requests being answered (the first middleware adds them), for a shutdown to wait for */
const requestsInFlight = new Set<http.ServerResponse>()

/* A GET event stream lasts as long as its reader stays, so it is not waited for. A request that
   answers with one (an MCP tool call) is, as is any request still awaiting its own durable write
   (a canvas copy), which the write queues do not know about. */
const openRequests = () =>
  [...requestsInFlight].filter(
    (res) => !(res.req.method === 'GET' && String(res.getHeader('content-type') ?? '').includes('text/event-stream')),
  )

/* what each open request is, for the log line when the limit runs out: its method and the route it
   matched, as written (`/api/live-activities/push-to-start/:token`), never the path it was sent to,
   which can carry a token. One that matched no route yet is named by its first path segment. */
const nameRequests = (open: http.ServerResponse[]) =>
  open
    .map((res) => {
      const req = res.req as express.Request
      const route: unknown = req.route?.path
      const where =
        typeof route === 'string'
          ? `${req.baseUrl ?? ''}${route}`
          : `/${(req.originalUrl ?? '').split(/[/?]/)[1] ?? ''}…`
      return `${req.method} ${where}`
    })
    .join(', ')

const requestsFinished = () =>
  new Promise<void>((resolve) => {
    const check = () => (openRequests().length ? setTimeout(check, 50) : resolve())
    check()
  })

const describeWrites = (w: ReturnType<typeof persist.pendingWrites>) =>
  `${w.frames} frames, ${w.versions} versions, ${w.components} components, ${w.background} background writes, ${w.awaited} awaited writes`

function shutDown(): void {
  if (shuttingDown) return
  shuttingDown = true
  const started = Date.now()
  setTimeout(() => {
    const open = openRequests()
    console.log(
      `[shutdown] the ${env.SHUTDOWN_LIMIT_MS} ms limit ran out; ${open.length} requests open${open.length ? ` (${nameRequests(open)})` : ''}, not stored: ${describeWrites(persist.pendingWrites())}`,
    )
    process.exit(0)
  }, env.SHUTDOWN_LIMIT_MS)
  stopIntake()
  const getFrame = (id: string) => store.getFrame(id)
  /* what the requests that finish meanwhile changed is written by a second flush after them */
  Promise.all([persist.flush(getFrame), requestsFinished()])
    .then(async ([waiting]) => {
      await persist.flush(getFrame)
      await closeDb()
      /* a write that failed its last try is still not stored: a dirty frame, above all */
      console.log(
        `[shutdown] done in ${Date.now() - started} ms; had waiting: ${describeWrites(waiting)}; not stored: ${describeWrites(persist.pendingWrites())}`,
      )
    })
    .catch((err) => console.error('[shutdown] failed', err))
    .finally(() => process.exit(0))
}

for (const sig of ['SIGINT', 'SIGTERM'] as const) process.once(sig, shutDown)

/* for tests only (tests/harness.ts spawns the server with an IPC channel): a `shutdown` message
   stops the server the way SIGTERM does. On Windows a signal cannot be caught, so `kill()` ends
   the process without the flush and a test restarting on the same database lost its writes. A
   harness that goes away (its channel closes) takes the server with it, rather than leave it
   holding the port and the data directory. */
if (env.DOOP_TEST_HOOKS && process.channel) {
  process.on('message', (message) => {
    if (message === 'shutdown') shutDown()
  })
  process.once('disconnect', shutDown)
}

/* a canvas's owner, link, workspace, folder or invites changed (server/store.ts): its room is
   decided again, and only then hears its new team, so a connection that lost access never does */
store.onAccessChanged((canvasId, teamChanged) => {
  void refreshRoomRoles(canvasId).then(() => teamChanged && actions.announceScopeChange(canvasId))
})

setInterval(
  () => void recheckOpenAccess().catch((error: unknown) => console.error('[access] re-check failed', error)),
  ACCESS_RECHECK_MS,
).unref()

workspaces.onCanvasSharingClosed(sharingClosed)

workspaces.onFrameStatusesChanged(actions.broadcastFrameStatuses)

/* Who may see what inside a workspace changed (a folder's sharing, a group, a
   member's role or departure, its approval setting): every open room hears each
   connection's role (all of them, in one read: the database may have moved a canvas
   into the workspace that the server's copy still files elsewhere), the workspace's
   actor sockets reconnect with theirs, and the members' dashboards refetch. */
folders.onAccessChanged((workspaceId) => {
  /* a join still reading its access may be into a canvas of this workspace: it reads again */
  invalidateWorkspaceAccess()
  void refreshRoomRoles(...openRooms())
  userEvents.notifyUsers(workspaces.workspaceMemberIds(workspaceId), { type: 'canvases' })
})

setInterval(() => {
  const now = Date.now()
  for (const [canvasId, byKey] of agentPresences) {
    for (const [key, p] of byKey) {
      /* an agent with a posted status is likely thinking between tool calls —
         keep it (and its status) on screen longer before expiring */
      if (now - p.lastSeen > (p.status ? 60_000 : 20_000)) {
        byKey.delete(key)
        broadcast(canvasId, { type: 'presence:leave', clientId: p.clientId })
        void actions.endAgentTasks(canvasId, p) // an agent that went silent is no longer "working on" anything
      }
    }
  }
}, 5000)

actions.wire(broadcast, agentTouch, openRooms)

/* idle streams settle through the canvas write entry: wired here, once, rather than by
   importing it */
wireCanvasWrites()

/* asset_refs follow each frame as it renders, its components' stylesheets included */
persist.viewAssetsThrough(composedHtml)

/* frames rest as references into their canvas's components (server/frameRest.ts) */
persist.restFramesThrough((canvasId) => {
  const canvas = store.getCanvas(canvasId)
  return storesCompactly(canvas) ? (canvas?.components ?? []) : undefined
})

/* after the room has been told: email for the people who were not in it */
onCanvasEvent(commentNotifications.onCanvasEvent)

onCanvasEvent(webhooks.onCanvasEvent)

onCanvasEvent(imageDescriptions.onCanvasEvent)

/* ------------------------------------------------- http api */

const app = express()

/* Railway/Fly terminate TLS in front of us; trust the proxy so req.protocol
   and secure cookies see https, and OAuth metadata echoes the right origin */
app.set('trust proxy', 1)

/* Express 5 defaults to the simple query parser; keep Express 4's (qs: `a[b]=1` is an object) */
app.set('query parser', 'extended')

/* a server shutting down takes no new request, not even a health check: a request on a
   connection kept alive is refused and the connection closed, so the client's retry reaches
   the server taking over */
app.use((_req, res, next) => {
  if (shuttingDown) {
    res.set('Connection', 'close').set('Retry-After', '1').status(503).json({ error: 'the server is restarting' })
    return
  }
  /* A request is done once its handler answers. A client that goes away mid-handler closes the
     response first while the handler is still at work, perhaps awaiting a write of its own: it
     stays counted until the handler answers (`res.end` still runs then), or a minute at most */
  requestsInFlight.add(res)
  const done = () => requestsInFlight.delete(res)
  const end = res.end.bind(res)
  res.end = ((...args: Parameters<typeof end>) => {
    done()
    return end(...args)
  }) as typeof res.end
  res.once('close', () => {
    if (res.writableEnded) done()
    else setTimeout(done, 60_000).unref()
  })
  next()
})

mountHealthRoutes(app)

/* every request is one operation: the component engine's work budget is counted against
   it, and the stall watchdog can name it while it runs (server/workBudget.ts). It is one
   write boundary too (server/journal.ts): what its handler changed is committed as the
   response starts (so the room hears of a write just before its author is answered, as
   it always did), and undone when the handler threw instead (`undoRequest`, below). A
   handler still at work when its client goes away commits what it has done by then, and
   whatever it does afterwards commits as it goes. */
app.use((req, res, next) => {
  const operation = beginOperation(`${req.method} ${req.path}`, canvasOfPath(req.path))
  const writes = openTransaction()
  res.locals.writes = writes
  const writeHead = res.writeHead.bind(res)
  res.writeHead = ((...args: Parameters<typeof writeHead>) => {
    writes.commit()
    return writeHead(...args)
  }) as typeof res.writeHead
  res.once('close', () => {
    writes.commit()
    /* an event stream is open for as long as its reader is there: not a slow operation */
    operation.quiet = String(res.getHeader('content-type') ?? '').includes('text/event-stream')
    endOperation(operation)
  })
  withinOperation(operation, () => writes.run(next))
})

mountDiagnosticsRoutes(app)

mountRelayRoutes(app)

mountAssetsRoutes(app)

/* better-auth handles /api/auth/* — mounted before express.json (it reads
   the raw body itself) and before the session gate below. Being mounted
   earlier means it also escapes the read-only rule on /api, so an admin
   who is viewing as someone else is filtered here instead:
     - the MCP OAuth flow authorises off the browser session, so it would
       mint a long-lived agent token belonging to the person being viewed,
       outliving the 15-minute view-as session entirely;
     - every other write (update-user, change-email, revoke-sessions, …)
       would edit the account of the person being viewed while the banner
       says "read only".
   An allowlist, not a blocklist: whatever endpoints a future better-auth
   plugin adds are refused by default rather than discovered later. */
const MCP_OAUTH_PATHS = /^\/api\/auth\/(mcp\/|oauth2\/(authorize|consent|continue|token))/

const VIEW_AS_ALLOWED = /^\/api\/auth\/(sign-out|admin\/stop-impersonating)$/

/* What better-auth's OAuth provider and its jwt plugin serve that Doop has no use for: client,
   consent and resource management over HTTP (clients register through /oauth2/register and
   people disconnect them in Settings), RP logout, and a JWT of the browser session. Refused
   rather than left for someone to find. What the discovery documents name stays: authorize,
   token, register, userinfo, and a client introspecting or revoking its own tokens. */
const UNUSED_AUTH_PATHS =
  /^\/api\/auth\/(token$|admin\/oauth2\/|oauth2\/(?!(authorize|token|register|consent|continue|userinfo|introspect|revoke)$))/

app.all('/api/auth/{*splat}', async (req, res, next) => {
  /* the endpoints of better-auth 1.6's provider, which clients and identity providers still
     call, answered by 1.7's (server/mcpOAuth.ts) */
  try {
    await legacyOAuthRequest(req)
  } catch (e) {
    if (e instanceof OAuthRequestError)
      return res.status(400).json({ error: 'invalid_request', error_description: e.message })
    return next(e)
  }
  if (UNUSED_AUTH_PATHS.test(req.path)) return res.status(404).json({ error: 'not found' })
  /* Admin → Sign-in turned email/password sign-up off: the form is hidden,
     and the call it would make is refused too. Sign-in, password resets and
     provider sign-ups go on as before. */
  if (req.path === '/api/auth/sign-up/email' && !getInstanceSettings().emailPasswordSignup) {
    return res
      .status(403)
      .json({ code: 'SIGNUP_DISABLED', message: 'Sign-up with email and password is off on this instance.' })
  }
  const restricted = MCP_OAUTH_PATHS.test(req.path) || (req.method !== 'GET' && !VIEW_AS_ALLOWED.test(req.path))
  if (restricted) {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) }).catch(() => null)
    if (session && (session.session as { impersonatedBy?: string | null }).impersonatedBy) {
      return res.status(403).json({ error: 'viewing as another user — read only' })
    }
  }
  toNodeHandler(auth)(req, res).catch(next)
})

/* Stripe webhooks: the signature covers the exact bytes, so this route takes
   the raw body and sits ahead of the JSON parser; no session — Stripe is the
   caller. Everything it does is in server/workspaces.ts. */
app.post('/stripe/webhook', express.raw({ type: '*/*', limit: '1mb' }), (req, res) => {
  workspaces.handleStripeWebhook(req, res).catch((err) => {
    reportError(err, { where: 'billing.webhook_crashed', req })
    if (!res.headersSent) res.status(500).json({ error: 'webhook handling failed' })
  })
})

for (const extension of extensions) {
  if (extension.webhookRouter) app.use(`/webhooks/${extension.id}`, extension.webhookRouter())
}

app.use(express.json({ limit: '10mb' }))

app.use(emptyBodyByDefault)

mountEditorPublicRoutes(app)

mountCliPublicRoutes(app)

/* agent keys, not browser sessions: ahead of the session gate on /api */
mountAgentApi(app)

app.all('/gemini-cloud/mcp/:id', (req, res, next) => {
  handleGeminiCloudMcp(req, res).catch(next)
})

app.all('/local-agent/mcp/:id', (req, res, next) => {
  handleLocalAgentMcp(req, res).catch(next)
})

/* Where a brand-new account lands: the canvas signup created for it
   (server/auth.ts databaseHooks), where the demo agent is waiting to
   perform. better-auth sends new Google / Microsoft / GitHub / SSO users here as
   their newUserCallbackURL and the email form comes here too, so every
   signup path shares one landing. Signed out, or without a canvas of their
   own any more, the dashboard will do. Ahead of the /api session guard:
   a browser arrives here, so a missing session is a redirect, not a 401. */
app.get(FIRST_CANVAS_PATH, async (req, res) => {
  const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) }).catch(() => null)
  /* ?connect=1 rides along: the lifecycle emails link here with a static URL
     and the canvas page opens the Connect AI modal on it. Signed out (an
     email opened in a fresh browser), the sign-in page gets this URL as its
     redirect_to, so the destination survives the sign-in. The bare path
     keeps sending a signed-out browser to the dashboard as before. */
  const connect = req.query.connect === '1' ? '?connect=1' : ''
  if (!session)
    return res.redirect(
      connect ? `${SIGN_IN_PATH}?redirect_to=${encodeURIComponent(`${FIRST_CANVAS_PATH}${connect}`)}` : '/',
    )
  /* ?signup=<method>: a provider sign-in that just created this account
     (src/pages/AuthPage.tsx). It rides on to wherever the account lands so
     the app can report the signup with its method, then drops it. */
  const method = typeof req.query[SIGNUP_PARAM] === 'string' ? parseSignupMethod(req.query[SIGNUP_PARAM]) : null
  const landing = new URLSearchParams(connect.slice(1))
  if (method) landing.set(SIGNUP_PARAM, method)
  const query = landing.size ? `?${landing}` : ''
  const canvasId = await firstCanvasOf(session.user.id)
  res.redirect(canvasId ? `/c/${canvasId}${query}` : `/${query}`)
})

/* Public: does an account exist for this email? Drives the login page's
   "no account found — sign up instead" prompt. Existence is already
   observable through signup's "user already exists" error, so this
   endpoint reveals nothing new. */
app.post('/api/account-exists', async (req, res) => {
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
  if (!email) return res.status(400).json({ error: 'email required' })
  const [row] = await db
    .select({ id: authSchema.user.id })
    .from(authSchema.user)
    .where(eq(authSchema.user.email, email))
  res.json({ exists: !!row })
})

/* Public: is SSO configured, and what should the login button say? Static
   build shared across self-hosted deploys can't know this at build time —
   see server/auth.ts loginProvidersConfig for what's safe to expose here. */
app.get('/api/oidc-config', (req, res) => {
  const providers = loginProvidersConfig()
  res.json({ ...providers, ...loginPolicy(providers.enabled) })
})

/* Public: the interface language for visitors who have not picked one. The
   client asks before its first render, so sign-in already speaks it. */
app.get('/api/locale-config', (_req, res) => {
  const config: LocaleConfig = { defaultLocale: env.DEFAULT_LOCALE }
  res.json(config)
})

/* Public: the PostHog project token the iOS app sends its events with,
   through /relay on this same origin. */
app.get('/api/analytics-config', (_req, res) => {
  res.json(analyticsConfig())
})

/* ------------------------------------------------------------------ */
/* Design sync ingest: the doop-sync snippet on a foreign origin posts */
/* DOM snapshots here. The canvas-scoped write-only secret in the path */
/* is the whole credential (no cookies), so this stays outside the     */
/* /api session gate and answers its own CORS preflight. The route-    */
/* level parser also accepts text/plain — that's what sendBeacon      */
/* sends when a page unloads mid-capture.                              */
/* ------------------------------------------------------------------ */

app.options('/ingest/:key', (_req, res) => {
  ingest.setIngestCors(res)
  res.status(204).end()
})

app.post('/ingest/:key', express.json({ limit: '10mb', type: () => true }), (req, res) => {
  ingest.handleIngest(req, res).catch((err) => {
    /* a refused write undoes the request; a failure after the frame was written leaves it */
    if (isImportWriteFailure(err)) undoRequestWrites(res)
    reportError(err, { where: 'ingest', req })
    if (!res.headersSent) res.status(500).json({ error: 'sync failed' })
  })
})

/* everything else under /api requires a logged-in user; the session's user
   is authoritative for names — clients don't get to pick who they are */
interface SessionUser {
  id: string
  name: string
  email: string
  /** the profile photo's URL; shown only when avatarUrl() admits it */
  image?: string | null
  role?: string | null
}

declare global {
  namespace Express {
    interface Request {
      user?: SessionUser
      /** admin's user id when this session is a "view as" — see /api/admin */
      impersonatedBy?: string
    }
  }
}

/* an OAuth redirect begun in the desktop app lands in the system browser,
   whose session (if any) is not the app's: relay it back to the app before
   the gate looks at that session (shared/desktopConnect.ts) */
app.get('/api/integrations/:provider/callback', relayDesktopCallback)

app.use('/api/live-activities', logLiveActivityRequests)

app.use('/api', async (req, res, next) => {
  try {
    const session = await auth.api.getSession({ headers: fromNodeHeaders(req.headers) })
    if (!session) return res.status(401).json({ error: 'unauthorized' })
    req.user = session.user
    req.impersonatedBy = (session.session as { impersonatedBy?: string | null }).impersonatedBy ?? undefined
    /* Viewing as someone else is read-only, full stop. Every doop mutation is
       a non-GET REST call — the websocket after `join` carries only cursor,
       editing and frame:drag — so this single rule covers the whole surface.
       better-auth's own routes are mounted earlier (/api/auth/*), so signing
       out and stop-impersonating are unaffected. */
    if (req.impersonatedBy && req.method !== 'GET') {
      return res.status(403).json({ error: 'viewing as another user — read only' })
    }
    next()
  } catch (err) {
    next(err)
  }
})

mountEditorSessionRoutes(app)

mountCliSessionRoutes(app)

/* Frames in REST answers. A client that composes frames itself says so with a header
   (shared/frameCompose.ts) and is answered with their source. Every other one (the
   native apps, a tab on an older bundle, a script) renders exactly the HTML it is
   given, so each frame in its answers carries the composed document: one place, for
   every route that answers with a frame, a list of frames or a canvas. */
app.use('/api', (req, res, next) => {
  if (req.get(COMPOSES_HEADER)) return next()
  const json = res.json.bind(res)
  res.json = (body?: unknown) => json(withComposedFrames(body))
  next()
})

mountMeRoutes(app)

mountMcpConsentRoutes(app)

app.use('/api/local-agent', localAgentRouter)

app.use('/api/image-descriptions', imageDescriptions.imageDescriptionsRouter)

app.use('/api/notifications', notificationsRouter)

app.use('/api/webhooks', webhooksRouter)

app.use('/api/fonts', fontsRouter)

app.use('/api/agents', customAgentsRouter)

app.use('/api/skills', skillsRouter)

mountCanvasSettingsRoutes(app)

app.use('/api/admin', adminRouter)

app.use('/api/community', communityRouter)

app.use('/api/automations', automationsRouter)

app.use('/api/integrations', integrationsRouter)

app.use('/api/workspaces', workspaces.workspacesRouter)

app.use('/api/workspaces', folderRouter)

app.use('/api/live-activities', liveActivitiesRouter)

startLiveActivityDelivery()

app.use('/api/billing', billing.billingRouter)

mountAgentSettingsRoutes(app)

app.use('/api/model-account', modelAccountsRouter)

app.use('/api/custom-providers', customProvidersRouter)

mountAgentKeysRoutes(app)

mountCanvasesRoutes(app)

mountCanvasMembersRoutes(app)

mountSyncRoutes(app)

mountGithubRoutes(app)

mountDesignTokensRoutes(app)

mountUploadsRoutes(app)

mountPagesRoutes(app)

mountFramesRoutes(app)

mountComponentsRoutes(app)

mountCommentsRoutes(app)

mountImportsRoutes(app)

mountCardsRoutes(app)

mountExportsRoutes(app)

mountMcpRoutes(app)

mountStaticRoutes(app)

/* ------------------------------------------------- websocket */

/* after every route: a handler that threw is undone, one that ran out of work budget
   answers 422, and whatever is left answers as a JSON error (server/http.ts) */
app.use(undoRequest)

app.use(accessNotSaved)

app.use(workBudgetRefusal)

app.use(canvasWriteRefusal)

app.use(routeErrorAnswer)

const server = http.createServer(app)

const wss = new WebSocketServer({
  server,
  path: '/ws',
  perMessageDeflate: {
    /* Compress canvas HTML and send small cursor and presence messages directly. */
    threshold: 1024,
    zlibDeflateOptions: { level: 3 },
    serverNoContextTakeover: true,
    clientNoContextTakeover: true,
  },
})

/* On shutdown: no new connection, and every open socket closed as a restart (1012), so its
   browser stops sending edits here and reconnects to the server taking over */
stopIntake = () => {
  server.close()
  server.closeIdleConnections()
  wss.close()
  for (const ws of wss.clients) ws.close(1012, 'server restarting')
}

attachRealtime(wss)

server.listen({ port: PORT, host: HOST }, () => {
  const displayHost = HOST?.includes(':') ? `[${HOST}]` : (HOST ?? 'localhost')
  console.log(`⟡ doop server     http://${displayHost}:${PORT}`)
  /* frame HTML is loaded per canvas; a canvas nobody has used for
     CANVAS_IDLE_MS gives it back, unless a room, agent or stream is on it.
     Started here, once the room state it asks about exists. */
  store.setInUse((canvasId) => {
    /* an agent or a stream may touch any page; people pin the pages they look at */
    if ((agentPresences.get(canvasId)?.size ?? 0) > 0 || actions.isCanvasStreaming(canvasId)) return true
    const people = [...room(canvasId)]
    /* a browser from before page loading holds the whole canvas */
    if (people.some((conn) => !conn.onDemand)) return true
    const pages = new Set(people.flatMap((conn) => [...conn.shown]))
    return pages.size > 0 && pages
  })
  /* a browser keeps the pages it read; one the server let go is no longer kept
     current there, so the browser reads it again before it shows it */
  store.onPageDropped((canvasId, pageId) => {
    for (const conn of room(canvasId)) {
      if (!conn.onDemand || !conn.pages.delete(pageId)) continue
      send(conn.ws, { type: 'page:dropped', pageId })
    }
  })
  setInterval(
    () => {
      const dropped = store.evictIdle(env.CANVAS_IDLE_MS)
      if (dropped) console.log(`[store] dropped the frame HTML of ${dropped} idle page(s)`)
      /* after the pages: a canvas's comments go once it is idle */
      actions.evictIdleComments(env.CANVAS_IDLE_MS)
    },
    Math.min(60_000, Math.max(1_000, env.CANVAS_IDLE_MS / 2)),
  ).unref()
  /* comments anchored before element ids: stamped now, while serving, so a
     slow or failing row can never keep the server from coming up */
  if (data.legacyCommentSelectors.size > 0) {
    outsideOperation('boot backfill: each frame is stamped and stored before its comments name the ids', () =>
      actions.backfillElementIds(data.legacyCommentSelectors),
    )
      .then(({ stamped, lost, failed }) =>
        console.log(
          `[comments] element ids: ${stamped} comment(s) re-anchored, ${lost} lost their element, ${failed} left for the next boot`,
        ),
      )
      .catch((err) => console.error('[comments] element id backfill failed:', err))
  }
  /* credentials stored before encryption (or under a rotated-out key) are
     sealed now; reads open either form, so serving need not wait for it */
  if (encryptionConfigured()) {
    resealSecrets(db)
      .then(({ resealed, failed }) => {
        if (resealed || failed)
          console.log(`[secrets] ${resealed} credential(s) sealed, ${failed} left for the next boot`)
      })
      .catch((err) => console.error('[secrets] reseal failed:', err))
  } else {
    console.warn('⟡ secrets           SECRETS_ENCRYPTION_KEYS unset — user credentials are stored unencrypted')
  }
  console.log(`⟡ mcp endpoint      http://localhost:${PORT}/mcp`)
  console.log(`⟡ websocket         ws://localhost:${PORT}/ws`)
  /* The Doop Agent failing silently is the one "why is nothing happening?"
     a self-hoster cannot debug from the UI — board cards and @mentions just
     sit there. Say so at boot, not only when the first card is queued. */
  const tier = serverTierInfo()
  const tierNames: Record<string, string> = {
    anthropic: 'Anthropic key',
    azure: 'Azure OpenAI deployment',
    mistral: 'Mistral key',
  }
  const tierHints: Record<string, string> = {
    anthropic: 'set ANTHROPIC_API_KEY',
    azure: 'set the AZURE_OPENAI_* vars',
    mistral: 'set MISTRAL_API_KEY',
  }
  console.log(
    tier.ready
      ? `⟡ doop agent        on — free tier on this server’s ${tierNames[tier.provider] ?? tier.provider}, then each user’s own model account`
      : `⟡ doop agent        no server key — runs only for users who connect their own model account (${tierHints[tier.provider] ?? 'set the provider key'} for a free tier; agents connected over MCP work regardless)`,
  )
  console.log(
    serverImageGenEnabled()
      ? '⟡ image generation  on — each user’s connected ChatGPT/OpenAI account, else this server’s OPENAI_API_KEY'
      : '⟡ image generation  on for users with a connected ChatGPT/OpenAI account only (set OPENAI_API_KEY to cover everyone else)',
  )
  /* from here on a blocked event loop is noticed from outside it (server/stallWatchdog.ts) */
  startStallWatchdog()
  /* and what it holds against what it has loaded, every few minutes (production) */
  startMemoryLog(env.MEMORY_LOG_MS)
  /* automations fire from here: one tick a minute over the due rows */
  startScheduler()
  startMcpTokenPrune()
  for (const extension of extensions) extension.startWorker?.()
})
