import { env } from './env.ts'
import {
  componentDetail,
  ComponentError,
  findComponent,
  importableEntry,
  libraryEntry,
  LibraryPlanError,
  consumersAmong,
  libraryConsumers,
  LibraryPublisherError,
  libraryStatus,
  mayPublishFrom,
  publishToLibrary,
  unpublishFromLibrary,
  usageOf,
} from './componentActions.ts'
import {
  hydrateLibraries,
  isLibrary,
  landingPageOf,
  libraryBlock,
  librariesForCanvas,
  librariesOfWorkspace,
  originOf,
  snapshotAsDef,
  workspaceCanvases,
} from './componentLibrary.ts'
import { z } from 'zod'
import { previewDocument } from './componentPreview.ts'
import { codeSchema, propSchema } from './componentTools.ts'
import { validated } from './validated.ts'
import { frameCreateSchema, framePatchSchema } from './frameSchemas.ts'
import { updateFrameMetaWithFit } from './frameFit.ts'
import { activeComponents, wireComponent, withWireComponents } from '../shared/components.ts'
import type { ComponentDef } from '../shared/components.ts'
import { PRO_UPLOAD_BYTES } from '../shared/billing.ts'
import { SIGN_IN_PATH } from '../shared/signInPath.ts'
import { canvasPages, framePageId, openingPageId, pageFrames, samePages } from '../shared/pages.ts'
import { normalizePageBackground } from '../shared/pageBackground.ts'
import { MAX_STACK_WRITES, type StackWrite } from '../shared/frameStack.ts'
import { normalizeRotation } from '../shared/frameRotation.ts'
import type { CommentAnchorInput } from '../shared/comments.ts'
import type { LocaleConfig } from '../shared/locales.ts'
import { FIRST_CANVAS_PATH, SIGNUP_PARAM, parseSignupMethod } from '../shared/firstCanvas.ts'
import { localAgentRouter, handleLocalAgentMcp, wake as wakeUserWork } from './localAgent.ts'
import { handleGeminiCloudMcp } from './geminiCloudMcp.ts'
import { analyticsConfig } from './analytics.ts'
import { mailSentTo } from './mailer.ts'
import { emailChangeAvailable } from './emailChange.ts'
import { geminiCloudWorkerFor } from './geminiCloudRuns.ts'
import http from 'node:http'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import express from 'express'
import { emptyBodyByDefault, routeErrorAnswer } from './http.ts'
import { eq, inArray, sql } from 'drizzle-orm'
import { toNodeHandler, fromNodeHeaders } from 'better-auth/node'
import { oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from '@better-auth/oauth-provider'
import { WebSocketServer, WebSocket } from 'ws'
import { GuideLimitError, PageLimitError, store, type HoldScope } from './store.ts'
import { parseGuide } from '../shared/guides.ts'
import { getImage } from './previews.ts'
import { LayerNotFoundError, layerRefFromQuery, layerSelector } from './layerExport.ts'
import * as actions from './actions.ts'
import { captureFeature, captureTokenResults } from './featureEvents.ts'
import { liveActivitiesRouter, logLiveActivityRequests, startLiveActivityDelivery } from './liveActivities.ts'
import { onCanvasEvent } from './events.ts'
import * as imageDescriptions from './imageDescriptions.ts'
import * as commentNotifications from './commentNotifications.ts'
import { mentionablePeople, resolveCommentMentions, threadAuthorIds } from './canvasPeople.ts'
import { notificationsRouter } from './notifications.ts'
import * as webhooks from './webhooks.ts'
import { webhooksRouter } from './webhookRoutes.ts'
import { fontsRouter } from './fontRoutes.ts'
import { AvatarInputError, clearAvatar, setAvatar } from './avatars.ts'
import { MAX_AVATAR_BYTES, avatarUrl } from '../shared/avatar.ts'
import { fontsForCanvas, hydrateFonts } from './fonts.ts'
import { addCanvasFont, uploadedFontResult } from './canvasFontUpload.ts'
import { MAX_FONT_BYTES } from '../shared/fonts.ts'
import { tokensCss, tokensMarkdown, tokensTailwind, type TokenEdit, type TokenResult } from '../shared/designTokens.ts'
import {
  canApproveCanvas,
  canEditCanvas,
  canManageCanvas,
  canvasAccessFor,
  canvasRole,
  canvasesAllowing,
  canvasesFor,
  canvasesHeld,
  listedCanvasesFor,
  connectionsAccess,
  guestCanvasRole,
  hasDurableCanvasAccess,
  isAdmin,
  mayFileIn,
  ownsCanvas,
  roomMessageNeeds,
} from './access.ts'
import { AccessNotSaved, forgetPeopleAccess } from './accessReads.ts'
import { firstCanvasOf } from './canvasRows.ts'
import { isCanvasRole, isLinkAccess, roleAllows, type CanvasRole } from '../shared/canvasRole.ts'
import { auth, initAuth, syncAdmins, getUserName, loginProvidersConfig } from './auth.ts'
import { getInstanceSettings, hydrateInstanceSettings, loginPolicy } from './instanceSettings.ts'
import { adminRouter } from './admin.ts'
import { communityRouter, parseListing, publishableFrames } from './community.ts'
import { automationsRouter, startScheduler } from './automations.ts'
import { startMcpTokenPrune } from './mcpTokens.ts'
import { consentClient, legacyOAuthRequest, MCP_SCOPES, OAuthRequestError } from './mcpOAuth.ts'
import { integrationsRouter, relayDesktopCallback } from './integrations.ts'
import { extensions } from './extensions.ts'
import * as workspaces from './workspaces.ts'
import * as folders from './folders.ts'
import { folderRouter } from './folderRoutes.ts'
import { uploadCap } from './entitlements.ts'
import { startStallWatchdog } from './stallWatchdog.ts'
import { startMemoryLog } from './memoryLog.ts'
import { beginOperation, endOperation, withinOperation, WorkBudgetError } from './workBudget.ts'
import { afterCommit, openTransaction, outsideOperation, transaction, type OpenTransaction } from './journal.ts'
import * as billing from './billing.ts'
import * as demo from './demo.ts'
import { closeDb, db, initDb } from './db/index.ts'
import { resealSecrets } from './secretBackfill.ts'
import { encryptionConfigured } from './secretBox.ts'
import * as authSchema from './db/auth-schema.ts'
import * as persist from './db/persist.ts'
import { handleMcpRequest } from './mcp.ts'
import { mountAgentApi } from './agentApi.ts'
import { createImportedWebpageFrame } from './webpageImport.ts'
import { refundUnlessDone } from './chargedWork.ts'
import { RendererBusyError } from './renderBrowser.ts'
import { reportError } from './errorReports.ts'
import { getAsset, reconcileAssetRefs, beginTicketUpload, endTicketUpload, createAsset } from './assets.ts'
import * as ingest from './ingest.ts'
import * as agentKeys from './agentKeys.ts'
import * as mcpConnections from './mcpConnections.ts'
import { mountEditorPublicRoutes, mountEditorSessionRoutes } from './editorConnect.ts'
import { mountCliPublicRoutes, mountCliSessionRoutes } from './cliConnect.ts'
import * as backgrounds from './backgrounds.ts'
import { serveIcon } from './iconProxy.ts'
import { servePhoto } from './photoProxy.ts'
import * as storage from './storage.ts'
import * as github from './github.ts'
import * as githubApp from './githubApp.ts'
import { seed } from './seed.ts'
import * as allowance from './allowance.ts'
import * as modelAccounts from './modelAccounts.ts'
import { getLocalAgentPreference } from './localAgentPreferences.ts'
import { getCliAgentPreferences } from './cliAgentPreferences.ts'
import { isLocalProvider, localAgentKindOf } from '../shared/localAgent.ts'
import { productFeedbackEnabled, productFeedbackRouter } from './productFeedback.ts'
import { serverTierInfo } from './agentModel.ts'
import { imageModelAvailability, serverImageGenEnabled } from './imageGen.ts'
import { setImagePref } from './imagePrefs.ts'
import { accountsView, listRunners } from './agentRunners.ts'
import { customProvidersEnabled } from './customProviderFetch.ts'
import { customProvidersRouter, modelAccountsRouter } from './routes/modelAccounts.ts'
import { setStoredDefault } from './agentDefaults.ts'
import { exceedsCardTargetLimit, MAX_CARD_TARGETS } from '../shared/cardScope.ts'
import { isRunnerProvider } from '../shared/agentRunner.ts'
import { mentionedRole } from '../shared/agents.ts'
import { hydrateCustomAgents, rosterFor, teamOfCanvas } from './customAgents.ts'
import { customAgentsRouter } from './customAgentRoutes.ts'
import { hydrateSkills, skillsForCanvas } from './skills.ts'
import type { AgentScope } from '../shared/customAgents.ts'
import type { CanvasSkills } from '../shared/skills.ts'
import { skillsRouter } from './skillRoutes.ts'
import { activeAgentTasks } from '../shared/agentActivity.ts'
import { ACTIVITY_SHOWN, colorFor, type GithubImportRunner } from '../shared/types.ts'
import { agentKeyOf } from '../shared/agentIdentity.ts'
import { readConnections } from './agentDefaults.ts'
import { localAgentRuns } from './localAgentRuns.ts'
import {
  CanvasMismatchError,
  FRAME_CHANGED,
  FrameVersionConflict,
  isImportWriteFailure,
  landImportFrame,
  readableSources,
  runCanvasWrite,
  wireCanvasWrites,
  type CanvasWriteResults,
} from './canvasWrites.ts'
import { updateLibraryConsumers } from './libraryUpdates.ts'
import { clientMessageSchema } from '../shared/roomSchemas.ts'
import { exportScaleSuffix, fitExportScale, fullFrameRenderScale, parseExportScale } from '../shared/exportScale.ts'
import { emailShare } from './canvasShares.ts'
import * as userEvents from './userEvents.ts'
import type {
  Actor,
  Canvas,
  ClientMessage,
  ElementComment,
  Frame,
  Presence,
  ServerMessage,
  WireCanvas,
  WireFrame,
} from '../shared/types.ts'
import { carriesHtml, frameMeta, htmlLoaded } from './frameHtml.ts'
import { composedFrame, composedHtml } from './frameCompose.ts'
import { storesCompactly } from './frameRest.ts'
import {
  forgetTokens,
  legacyFrame,
  rememberTokens,
  restyledFrames,
  type LegacyFrame,
  type SentFrames,
  type SharedChange,
} from './legacyFrames.ts'
import { canvasAppBanner } from '../shared/iosApp.ts'
import { COMPOSES_HEADER } from '../shared/frameCompose.ts'
import { rateLimiter } from './rateLimit.ts'

const PORT = env.PORT
const HOST = env.HOST

/* Identifies the client bundle this process serves. Hashing dist/index.html
   works because Vite writes hashed asset names into it — any frontend change
   changes the hash, while server-only deploys and plain restarts do not.
   Clients compare it across reconnects to know their loaded bundle is stale. */
const BUILD_ID = (() => {
  try {
    return createHash('sha1')
      .update(readFileSync(path.join(process.cwd(), 'dist', 'index.html')))
      .digest('hex')
      .slice(0, 12)
  } catch {
    return 'dev'
  }
})()

/* boot: connect the DB, hydrate memory, import pre-DB store.json once */
await initDb()
await backgrounds.initBackgrounds()
initAuth()
await syncAdmins() // ADMIN_EMAILS -> user.role, for accounts that already exist
await hydrateCustomAgents() // before the logs: an interrupted claim is told apart by its agent's name
await hydrateSkills()
let data = await persist.hydrate()
if (data.canvases.length === 0 && (await persist.importLegacyJson())) {
  data = await persist.hydrate()
}
store.init(data.canvases)
await workspaces.hydrateWorkspaces() // before the first request: canvasRole reads membership
await folders.hydrateFolders() // and folders and groups
await hydrateInstanceSettings() // the sign-in policy, read on every signup
await webhooks.hydrateWebhooks()
await hydrateFonts() // before the first request: frame writes add the faces they use
await hydrateLibraries() // and the workspace library components they name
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

/* ------------------------------------------------- realtime rooms */

interface Conn {
  ws: WebSocket
  canvasId: string
  /** the session's user. Unset for a signed-out guest on a link-shared canvas. */
  userId?: string
  /** what it may do on the canvas, read when it joined and again whenever its access changes
   *  (`refreshRoomRoles`), so a link changed mid-visit takes effect without a reconnect */
  role: CanvasRole
  /** may it mark frames approved (never a silent connection) */
  approver: boolean
  /** the newest access re-check that started for it (`recheckConnections`) */
  recheck?: number
  presence: Presence
  /** an admin viewing as someone else: receives updates, emits nothing.
   *  Showing their borrowed identity as a live cursor would tell the room
   *  the owner is here when they aren't. */
  silent?: boolean
  /** the pages whose frames this browser was sent with their HTML (`init`,
   *  `page:frames`): it gets their frames' HTML from then on */
  pages: Set<string>
  /** the canvas's pages when it joined: of these, only `pages` come with HTML.
   *  A page made since holds nothing the browser was not sent, so it comes whole */
  joinedPages: Set<string>
  /** the pages this browser shows (`pages:shown`; the page it joined on until
   *  it says): their HTML stays in memory (store.evictIdle). A page it only
   *  read (`page:load` for an export or an undo) is not one of them */
  shown: Set<string>
  /** the browser reads pages as it opens them (its join said `pagesOnDemand`).
   *  One from before (an open tab on an older bundle, the native apps) is sent
   *  the whole canvas and every frame's HTML, as it always was */
  onDemand: boolean
  /** the browser composes frames itself from the canvas's tokens and components
   *  (its join said `composesFrames`), so it is sent each frame's source. One that
   *  did not say so (the native apps, a tab on an older bundle) renders exactly the
   *  HTML it is sent: it gets every frame composed, and again whenever the tokens or
   *  a component's stylesheet change (`restyleForLegacy`) */
  composes: boolean
  /** legacy connections only: a key of what the canvas supplied to each frame's document
   *  when it was last sent (server/legacyFrames.ts), so a shared-style change sends just
   *  the frames it restyles */
  sent: SentFrames
}

/* What a signed-out guest is not sent: the team's conversation (comments,
   agent tasks and their feedback, the activity feed) and its memory. A guest
   sees the frames; the rest is for people with an account. */
const GUEST_HIDDEN: ReadonlySet<ServerMessage['type']> = new Set([
  'task',
  'feedback',
  'comment',
  'activity',
  'decision',
  'proposal',
  'reference',
  'guidelines',
  /* an agent's status line is its task's summary (setAgentStatus) */
  'status',
] satisfies ServerMessage['type'][])

/** A presence as a guest sees it: without the status line, which carries
 *  the same task summary GUEST_HIDDEN keeps from them. */
function guestPresence<P extends Presence>({ status: _status, ...presence }: P): Omit<P, 'status'> {
  return presence
}

/** A room message as a guest may see it, or null when it is withheld. */
function forGuest(msg: ServerMessage): ServerMessage | null {
  if (GUEST_HIDDEN.has(msg.type)) return null
  return msg.type === 'presence:join' ? { ...msg, presence: guestPresence(msg.presence) } : msg
}

const conns = new Map<WebSocket, Conn>()
/** sockets whose join is still on its way */
const joining = new WeakSet<WebSocket>()

function room(canvasId: string): Conn[] {
  return [...conns.values()].filter((c) => c.canvasId === canvasId)
}

/** The canvases with a room open: what a notice for many canvases goes to. */
function openRooms(): Set<string> {
  return new Set([...conns.values()].map((conn) => conn.canvasId))
}

/** A changed profile photo reaches every room the person is in: their
 *  presence is re-announced with the new face (a join for a known clientId
 *  is an update on the client). */
function refreshPresenceImage(userId: string, image: string | undefined): void {
  for (const conn of conns.values()) {
    if (conn.userId !== userId || conn.silent) continue
    conn.presence = { ...conn.presence, image }
    broadcast(conn.canvasId, { type: 'presence:join', presence: conn.presence }, conn.presence.clientId)
  }
}

/** The role one room connection holds (null once its canvas is gone): decided when it joined,
 *  and again whenever its access changes (`refreshRoomRoles`), never per message. */
function connRole(conn: Conn): CanvasRole | null {
  return store.getCanvas(conn.canvasId) ? conn.role : null
}

/* After an access change (a share link, an invite, a workspace or folder): every connection in
   these rooms is decided again from one read of the canvases and one of the people, learns its
   new role (the editor goes read-only, or back), and anyone left with no access at all is
   disconnected rather than kept on the live feed. */
/* how many access changes each room was handed, and how many workspace-wide ones there were: a
   join that read across one reads again (`joinMark`) */
const accessChanges = new Map<string, number>()
let workspaceAccessChanges = 0

function joinMark(canvasId: string): string {
  return `${accessChanges.get(canvasId) ?? 0}/${workspaceAccessChanges}`
}

function refreshRoomRoles(...canvasIds: string[]): Promise<void> {
  const ids = new Set(canvasIds)
  for (const id of ids) accessChanges.set(id, (accessChanges.get(id) ?? 0) + 1)
  /* until each connection is decided again it is sent nothing: what the room sends meanwhile
     waits, and goes to it only if it may still see it */
  /* numbered now, before anything awaits: an older re-check still on its way leaves these
     connections to this one */
  const seq = ++rechecks
  for (const conn of conns.values())
    if (ids.has(conn.canvasId)) {
      conn.recheck = seq
      if (!held.has(conn.ws)) held.set(conn.ws, [])
    }
  return recheckConnections(canvasIds, seq).catch((error: unknown) => {
    /* a role must not outlive a change it could not read: the connections rejoin, and their join
       reads their access again */
    console.error('[access] room re-check failed; its connections rejoin', error)
    for (const conn of conns.values()) if (ids.has(conn.canvasId)) conn.ws.close(1011, 'access re-check failed')
  })
}

/* the messages for each connection whose access is being decided again (`refreshRoomRoles`) */
const held = new Map<WebSocket, string[]>()
/** what one held connection may keep waiting; past it, it is closed and joins again */
const MAX_HELD_CHARS = 8 * 1024 * 1024
const heldChars = new Map<WebSocket, number>()

/** Send what a re-decided connection was held from, then let it through again. */
function release(ws: WebSocket) {
  const waiting = held.get(ws)
  held.delete(ws)
  heldChars.delete(ws)
  if (ws.readyState === WebSocket.OPEN) for (const data of waiting ?? []) ws.send(data)
}
/* a canvas's owner, link, workspace, folder or invites changed (server/store.ts): its room is
   decided again, and only then hears its new team, so a connection that lost access never does */
store.onAccessChanged((canvasId, teamChanged) => {
  void refreshRoomRoles(canvasId).then(() => teamChanged && actions.announceTeam(canvasId))
})

/* A change made in the database itself has nobody to announce it: every 30 s every open room is
   decided again from one read of their canvases and one of their people. A connection hears only
   a role that changed. */
const ACCESS_RECHECK_MS = 30_000

async function recheckOpenAccess() {
  /* what this finds is what every request reads from now on: the people's cached access goes too,
     so a reconnect or a ticket asked for after a socket is closed reads the database */
  forgetPeopleAccess()
  const seq = ++rechecks
  for (const conn of conns.values()) conn.recheck = seq
  try {
    await recheckConnections([...openRooms()], seq, { quiet: true })
  } catch (error) {
    /* a connection an access change paused (`refreshRoomRoles`) is this check's to let through
       since it took its number: one it could not decide rejoins, and its join reads its access,
       rather than waiting, unheard, for a later check */
    for (const conn of conns.values())
      if (conn.recheck === seq && held.has(conn.ws)) conn.ws.close(1011, 'access re-check failed')
    throw error
  }
}

setInterval(
  () => void recheckOpenAccess().catch((error: unknown) => console.error('[access] re-check failed', error)),
  ACCESS_RECHECK_MS,
).unref()

/* each re-check numbered as it starts: one that finishes after a newer one began for the same
   connection read an older state, and leaves the connection to the newer one */
let rechecks = 0

async function recheckConnections(canvasIds: readonly string[], seq: number, { quiet = false } = {}) {
  /* the change's own writes are queued by the time this reads */
  await new Promise((resolve) => setImmediate(resolve))
  const ids = new Set(canvasIds)
  /* a connection that joined meanwhile read its access after the change (its join checks) */
  const open = [...conns.values()].filter((conn) => ids.has(conn.canvasId) && conn.recheck === seq)
  const checked = open.flatMap((conn) => {
    const canvas = store.getCanvas(conn.canvasId)
    if (!canvas) held.delete(conn.ws)
    return canvas ? [{ conn, canvas, userId: conn.userId }] : []
  })
  const decided = await connectionsAccess(checked)
  checked.forEach(({ conn }, i) => {
    const { role, approver } = decided[i]!
    if (conns.get(conn.ws) !== conn || conn.recheck !== seq) return
    if (!role) {
      /* held until the socket is gone (its close handler lets go), so nothing reaches it meanwhile */
      conn.ws.close(4403, 'no access')
      return
    }
    const unchanged = conn.role === role && conn.approver === (approver && !conn.silent)
    conn.role = role
    conn.approver = approver && !conn.silent
    release(conn.ws)
    if (quiet && unchanged) return
    send(conn.ws, { type: 'role', role, approver: conn.approver })
    /* the room now drops this visitor's editing messages, including the one
       that would clear their badge, so clear it for them */
    if (!roleAllows(role, 'edit') && conn.presence.activeFrameId) {
      conn.presence.activeFrameId = null
      broadcast(
        conn.canvasId,
        { type: 'editing', clientId: conn.presence.clientId, frameId: null },
        conn.presence.clientId,
      )
    }
  })
}

/* A canvas went private because its workspace keeps canvases to the team:
   open tabs drop the link level and the gallery listing they show, and link
   visitors lose the room. */
function sharingClosed(canvasId: string): Promise<void> {
  broadcast(canvasId, { type: 'canvas:sharing-closed' })
  return refreshRoomRoles(canvasId)
}
workspaces.onCanvasSharingClosed(sharingClosed)

/* Who may see what inside a workspace changed (a folder's sharing, a group, a
   member's role or departure, its approval setting): every open room hears each
   connection's role (all of them, in one read: the database may have moved a canvas
   into the workspace that the server's copy still files elsewhere), the workspace's
   actor sockets reconnect with theirs, and the members' dashboards refetch. */
folders.onAccessChanged((workspaceId) => {
  /* a join still reading its access may be into a canvas of this workspace: it reads again */
  workspaceAccessChanges++
  void refreshRoomRoles(...openRooms())
  userEvents.notifyUsers(workspaces.workspaceMemberIds(workspaceId), { type: 'canvases' })
})

function send(ws: WebSocket, msg: ServerMessage) {
  if (ws.readyState !== WebSocket.OPEN) return
  const waiting = held.get(ws)
  if (!waiting) return ws.send(JSON.stringify(msg))
  const data = JSON.stringify(msg)
  const chars = (heldChars.get(ws) ?? 0) + data.length
  /* too much waiting (a long stream while the database is slow): it rejoins rather than piling up */
  if (chars > MAX_HELD_CHARS) {
    held.set(ws, [])
    heldChars.delete(ws)
    ws.close(1011, 'access re-check took too long')
    return
  }
  heldChars.set(ws, chars)
  waiting.push(data)
}

function broadcast(canvasId: string, msg: ServerMessage, excludeClientId?: string) {
  /* composed once for the connections that cannot compose, however many they are */
  let legacy: LegacyFrame | undefined
  const composed = (frame: WireFrame) => (legacy ??= legacyFrameOf(canvasId, frame))
  for (const c of room(canvasId)) {
    if (excludeClientId && c.presence.clientId === excludeClientId) continue
    const shown = c.userId ? msg : forGuest(msg)
    if (shown) send(c.ws, forPages(c, shown, composed))
  }
  if (msg.type === 'tokens') restyleForLegacy(canvasId, { tokens: true }, msg.actor)
  if (msg.type === 'component') restyleForLegacy(canvasId, { componentId: msg.id }, msg.actor)
  if (msg.type === 'frame:deleted') for (const c of room(canvasId)) c.sent.delete(msg.frameId)
}

/** A frame's composed document for connections that cannot compose. Mid-stream or
 *  mid-playback the document is a prefix: nothing goes into a half-written top. */
function legacyFrameOf<F extends WireFrame>(canvasId: string, frame: F): LegacyFrame<F> {
  return legacyFrame(store.getCanvas(canvasId), frame, { partial: actions.isFrameStreaming(frame.id) })
}

/** A frame as this connection is to get it: its source for a browser that composes,
 *  the composed document for one that does not (what it was sent is remembered). */
function frameFor<F extends WireFrame>(
  conn: Pick<Conn, 'composes' | 'sent' | 'canvasId'>,
  frame: F,
  composed: (frame: F) => LegacyFrame<F> = (source) => legacyFrameOf(conn.canvasId, source),
): F {
  if (conn.composes || !carriesHtml(frame)) return frame
  const legacy = composed(frame)
  conn.sent.set(frame.id, legacy.key)
  return legacy.frame
}

/** The canvas's tokens or a component's stylesheet changed, which writes no frame:
 *  connections that cannot compose are sent each frame whose document it changed, as a
 *  `frame:updated`. Only frames the change can reach are composed, once each
 *  (server/legacyFrames.ts); one the change also rewrote has gone out already. */
function restyleForLegacy(canvasId: string, change: SharedChange, actor: Actor) {
  const legacy = room(canvasId).filter((c) => !c.composes)
  const canvas = legacy.length ? store.getCanvas(canvasId) : undefined
  if (!canvas) return
  const streaming = (frame: Frame) => actions.isFrameStreaming(frame.id)
  for (const { frame, to } of restyledFrames(canvas, change, legacy, streaming))
    for (const conn of to) send(conn.ws, { type: 'frame:updated', frame, actor })
}

/** A frame on a page this browser has not loaded goes to it without its HTML
 *  (and so does one whose HTML the server does not hold): the browser reads
 *  that page whole when it opens it. */
function forPages(conn: Conn, msg: ServerMessage, composed?: (frame: WireFrame) => LegacyFrame): ServerMessage {
  if (msg.type !== 'frame:created' && msg.type !== 'frame:updated') return msg
  const canvas = store.getCanvas(conn.canvasId)
  const pageId = canvas && framePageId(canvas, msg.frame as Frame)
  const sendsHtml = !conn.onDemand || (!!pageId && (conn.pages.has(pageId) || !conn.joinedPages.has(pageId)))
  if (sendsHtml && carriesHtml(msg.frame))
    return conn.composes ? msg : { ...msg, frame: frameFor(conn, msg.frame, composed) }
  return { ...msg, frame: frameMeta(msg.frame) }
}

/** The canvas as `init` sends it: every frame's metadata, and the HTML of the
 *  frames on `pageId` (`'all'`: every page, for a join from before page loading;
 *  `'none'`: no page) where the whole page is in memory. Those pages are listed in `loadedPageIds`; the
 *  browser asks for any other with `page:load`. */
function canvasForInit(
  canvas: Canvas,
  pageId: string,
  conn: Pick<Conn, 'composes' | 'sent' | 'canvasId'>,
): { canvas: WireCanvas; loadedPageIds: string[] } {
  const asked = pageId === 'all' ? canvasPages(canvas).map((page) => page.id) : [pageId]
  const loaded = new Set(asked.filter((id) => store.isPageLoaded(canvas.id, id)))
  const frames = canvas.frames.map((frame) =>
    loaded.has(framePageId(canvas, frame)) ? frameFor(conn, frame) : frameMeta(frame),
  )
  return { canvas: { ...withWireComponents(canvas), frames }, loadedPageIds: [...loaded] }
}

/** The page a join opens on: the page of the frame the browser's URL links,
 *  else the page it names (or shows, on a rejoin), else the canvas's default
 *  (shared/pages.ts, the same rule the browser follows). */
function joinPage(canvas: Canvas, msg: { pageId?: unknown; frameId?: unknown }): string {
  const search = new URLSearchParams()
  if (typeof msg.frameId === 'string') search.set('frame', msg.frameId)
  if (typeof msg.pageId === 'string') search.set('page', msg.pageId)
  return openingPageId({ ...canvas, landingPageId: landingPageOf(canvas) }, search.toString())
}

/** most pages one browser keeps in memory by showing them (a prototype's
 *  screens across pages, the editor's page) */
const MAX_SHOWN_PAGES = 20

/** The canvas's pages among those a `pages:shown` names. */
function shownPages(canvasId: string, pageIds: unknown): Set<string> {
  const canvas = store.getCanvas(canvasId)
  if (!canvas || !Array.isArray(pageIds)) return new Set()
  const known = new Set(canvasPages(canvas).map((page) => page.id))
  return new Set(
    pageIds.filter((id): id is string => typeof id === 'string' && known.has(id)).slice(0, MAX_SHOWN_PAGES),
  )
}

/** `page:load`: read the page and send its frames whole. From the moment they
 *  are sent this browser gets the page's frames with their HTML, so nothing
 *  written after the read is missed: the room sends in order on one socket. */
async function sendPage(conn: Conn, pageId: string): Promise<void> {
  const reading = beginOperation('room page:load', conn.canvasId)
  try {
    await readAndSendPage(conn, pageId)
  } finally {
    endOperation(reading)
  }
}

async function readAndSendPage(conn: Conn, pageId: string, attempt = 0): Promise<void> {
  const canvas = store.getCanvas(conn.canvasId)
  if (!canvas || !canvasPages(canvas).some((page) => page.id === pageId)) return
  try {
    await store.loadPages(conn.canvasId, [pageId])
  } catch (error) {
    console.error('[room] could not load a page', conn.canvasId, pageId, error)
    send(conn.ws, { type: 'page:failed', pageId })
    return
  }
  /* closed, or no longer allowed in, while the page was read */
  if (conns.get(conn.ws) !== conn || !connRole(conn)) return
  const current = store.getCanvas(conn.canvasId)
  if (!current) return
  const frames = pageFrames(current, pageId)
  /* a frame moved onto the page meanwhile: read again */
  if (!frames.every(htmlLoaded)) {
    if (attempt < 3) return readAndSendPage(conn, pageId, attempt + 1)
    send(conn.ws, { type: 'page:failed', pageId })
    return
  }
  conn.pages.add(pageId)
  send(conn.ws, { type: 'page:frames', pageId, frames: frames.map((frame) => frameFor(conn, frame)) })
}

/* Agents show up in presence while they are actively calling tools. */
interface AgentPresence extends Presence {
  lastSeen: number
}
const agentPresences = new Map<string, Map<string, AgentPresence>>() // canvasId -> agent identity -> presence

function agentTouch(
  canvasId: string,
  agent: Pick<Actor, 'name' | 'owner' | 'brand' | 'agentKey'>,
  frameId?: string | null,
  status?: string | null,
) {
  const owner = agent.owner
  /* one presence per agent identity (shared/agentIdentity.ts), not per name:
     two agents both called "Claude" are two faces */
  const key = agentKeyOf(agent)
  let byKey = agentPresences.get(canvasId)
  if (!byKey) agentPresences.set(canvasId, (byKey = new Map()))
  let p = byKey.get(key)
  const isNew = !p
  if (!p) {
    p = {
      clientId: `agent:${key}`,
      name: agent.name,
      color: colorFor(agent.name),
      kind: 'agent',
      owner,
      brand: agent.brand,
      ...(agent.agentKey ? { agentKey: agent.agentKey } : {}),
      lastSeen: Date.now(),
      activeFrameId: frameId ?? null,
    }
    byKey.set(key, p)
  }
  p.lastSeen = Date.now()
  if (owner && !p.owner) p.owner = owner
  /* a presence first seen through a task update has no client to read; the
     next tool call brings one, and viewers get the presence again */
  const learnedBrand = !isNew && !!agent.brand && p.brand !== agent.brand
  if (learnedBrand) p.brand = agent.brand
  if (frameId !== undefined) p.activeFrameId = frameId
  let statusChanged = false
  if (status !== undefined) {
    const next = status?.trim() || undefined
    if (p.status !== next) {
      p.status = next
      statusChanged = true
    }
  }
  if (isNew || learnedBrand) {
    broadcast(canvasId, { type: 'presence:join', presence: p })
  } else {
    if (frameId !== undefined) {
      broadcast(canvasId, { type: 'editing', clientId: p.clientId, frameId: p.activeFrameId ?? null })
    }
    if (statusChanged) {
      broadcast(canvasId, { type: 'status', clientId: p.clientId, status: p.status ?? null })
    }
  }
}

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

app.get('/healthz', (_req, res) => res.json({ ok: true }))

/* how many canvases have their frame HTML in memory (store.load / evictIdle), and the database
   writes that failed since boot, by table (persist.writeFailureCounts) */
app.get('/healthz/store', (_req, res) => {
  res.json({
    ...store.stats(),
    /* canvases with their comments in memory (actions.comments), and with their tasks */
    comments: actions.commentsInMemory(),
    tasks: actions.tasksInMemory(),
    writeFailures: persist.writeFailureCounts(),
  })
})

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

/* The headless renderer's counters, for an uptime check that alerts when
   renders stop (kills climbing, a queue that never drains). Lazy, so a boot
   never pays for puppeteer-core just to answer it. */
app.get('/healthz/renderer', async (_req, res) => {
  const { rendererStatus } = await import('./screenshot.ts')
  res.json(rendererStatus())
})

/* for tests only (tests/harness.ts sets DOOP_TEST_HOOKS): answers once the database writes the
   server has waiting have landed, so a test restarts on stored state instead of guessing how long
   the frame debounce and the writes behind it take (persist.settleWrites) */
if (env.DOOP_TEST_HOOKS) {
  app.post('/test/settle-writes', async (_req, res) => {
    await persist.settleWrites((id) => store.getFrame(id))
    res.json({ ok: true })
  })
  /* the 30 s access re-check, now, so a test need not wait for it */
  app.post('/test/recheck-access', async (_req, res) => {
    await recheckOpenAccess()
    res.json({ ok: true })
  })
  /* the mail sent to one address, oldest first, so a test can open the links in it. Never in
     production: reset and verification links are in it, so it would hand out any account */
  if (!env.isProduction)
    app.get('/test/mail', (req, res) => {
      res.json(mailSentTo(String(req.query.to ?? '')))
    })
  /* one SQL statement on the server's own database, answered with its rows: a test stands in for
     someone changing the database by hand (an embedded PGlite has one writer, the server) */
  if (!env.isProduction)
    app.post('/test/sql', express.json(), async (req, res) => {
      const result = await db.execute(sql.raw(String(req.body?.sql ?? '')))
      res.json({ rows: result.rows })
    })
}

/* ------------------------------------------------------------------ */
/* PostHog relay: the client sends analytics + session-replay traffic  */
/* to this origin (/relay/...) and we forward it, so ad blockers that  */
/* match PostHog's domains never see a request to block. Mounted       */
/* before express.json — replay payloads are compressed binary and     */
/* must pass through untouched. Cookies are stripped: our auth session */
/* must not leak to a third party.                                     */
/* ------------------------------------------------------------------ */

const PH_INGEST = env.POSTHOG_INGEST_HOST
const PH_ASSETS = env.POSTHOG_ASSETS_HOST
const PH_DROP_HEADERS = new Set(['host', 'connection', 'cookie', 'content-length', 'accept-encoding'])

app.use('/relay', async (req, res) => {
  /* /static/* is PostHog's CDN (lazy bundles, toolbar); everything else
     (/e, /s, /flags, /array) is the ingestion API */
  const upstream = req.url.startsWith('/static/') ? PH_ASSETS : PH_INGEST

  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === 'string' && !PH_DROP_HEADERS.has(k)) headers[k] = v
  }
  /* keep the incoming XFF chain — its first entry is the real client IP
     and PostHog geolocates from it. Overwriting with req.ip would send
     Railway's edge-PoP address instead (trust proxy only strips one hop).
     Fall back to req.ip when there is no chain (local dev). */
  if (!headers['x-forwarded-for'] && req.ip) headers['x-forwarded-for'] = req.ip

  try {
    /* the body read must sit inside the try: navigating away mid-upload
       aborts big session-replay POSTs, which rejects this stream — left
       uncaught, that single abort would take down the whole process */
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    const body = Buffer.concat(chunks)

    const r = await fetch(upstream + req.url, {
      method: req.method,
      headers,
      body: body.length ? body : undefined,
      signal: AbortSignal.timeout(15_000),
    })
    /* accept-encoding was stripped, so the body is identity — but drop
       length/encoding headers anyway and let Express size the response */
    res.status(r.status)
    r.headers.forEach((v, k) => {
      if (k !== 'content-length' && k !== 'content-encoding' && k !== 'transfer-encoding' && k !== 'connection')
        res.set(k, v)
    })
    res.send(Buffer.from(await r.arrayBuffer()))
  } catch {
    /* analytics must never surface errors to the app */
    if (!res.headersSent) res.status(502)
    res.end()
  }
})

/* ------------------------------------------------------------------ */
/* Public frame images: /i/<frameId>.png|jpg — shareable/hotlinkable   */
/* (og:image etc). Unauthenticated by the same unguessable-id logic as */
/* canvas share links; renders the CURRENT frame, so embedded images   */
/* stay up to date as the design iterates. Caching, rate limiting and  */
/* render dispatch live in previews.ts — this route is HTTP only.      */
/* ------------------------------------------------------------------ */

/** A full render queue is a 503 with Retry-After, not a 500: the renderer is
 *  healthy, only busy, and the client should come back in a few seconds. */
function sendRenderFailure(res: express.Response, error: unknown, fallback = 'render failed') {
  if (error instanceof RendererBusyError) {
    res.set('Retry-After', '10')
    return res.status(503).json({ error: error.message })
  }
  reportError(error, { where: 'render', req: res.req })
  return res.status(500).json({ error: error instanceof Error ? error.message : fallback })
}

app.get('/i/:id.:ext', async (req, res) => {
  const { id, ext } = req.params as { id: string; ext: string }
  if (ext !== 'png' && ext !== 'jpg') return res.status(404).end()
  /* metadata only: a cached image needs no html, and a render reads the
     one frame's html when it starts (store.renderableFrame) */
  const frame = store.getFrame(id)
  if (!frame) return res.status(404).end()

  /* ?element=<data-doop-id> or ?selector=<css>: one layer, cut from the render */
  const layer = layerRefFromQuery(req.query)
  if (layer === null) return res.status(400).json({ error: 'element must be a data-doop-id; selector a CSS selector' })
  /* any multiplier the export picker offers; a missing or unreadable one
     is 1x, as before there was a picker */
  const requested = fitExportScale(frame, parseExportScale(req.query.scale) ?? 1)
  const preview = !layer && ext === 'jpg' && req.query.preview !== undefined
  const scale = layer || preview ? requested : fullFrameRenderScale(frame, requested)
  let result: Awaited<ReturnType<typeof getImage>>
  try {
    result = await getImage(frame, {
      ext,
      scale,
      quality: Math.min(100, Math.max(1, Number(req.query.quality) || 90)),
      /* ?preview — the dashboard-card variant; see previews.ts */
      preview,
      layer: layer ? layerSelector(layer) : undefined,
      ip: req.ip ?? 'unknown',
      /* the render limit targets anonymous hotlink abuse — a logged-in user
         loading a dashboard of many canvases shouldn't hit it (and behind
         the Railway proxy many users can share one req.ip). Only called
         when the budget is exhausted, so cached serves stay auth-free. */
      isAuthenticated: async () =>
        !!(await auth.api.getSession({ headers: fromNodeHeaders(req.headers) }).catch(() => null)),
    })
  } catch (e) {
    if (e instanceof LayerNotFoundError) return res.status(404).json({ error: e.message })
    return sendRenderFailure(res, e)
  }
  if (result.status === 'rate-limited') {
    res.set('Retry-After', '60')
    return res.status(429).json({ error: 'render rate limit — cached URLs are unaffected' })
  }
  const { buf } = result

  res.set('Content-Type', ext === 'jpg' ? 'image/jpeg' : 'image/png')
  res.set('Cache-Control', 'public, max-age=60')
  if (req.query.download !== undefined) {
    const safe = frame.name.replace(/[^\w\- ]+/g, '').trim() || 'frame'
    const part = layer ? ` ${'elementId' in layer ? layer.elementId : 'layer'}` : ''
    res.set('Content-Disposition', `attachment; filename="${safe}${part}${exportScaleSuffix(scale)}.${ext}"`)
  }
  res.send(buf)
})

/* ------------------------------------------------------------------ */
/* Uploaded assets: /a/<assetId>.<ext> — written once by the upload_asset */
/* MCP tool, immutable thereafter, so far-future caching is safe. Public  */
/* by the same unguessable-id logic as /i/ (frame HTML embedding these    */
/* URLs renders for anyone who can see the canvas).                       */
/* ------------------------------------------------------------------ */

app.get('/a/:id.:ext', async (req, res) => {
  const { id, ext } = req.params as { id: string; ext: string }
  try {
    const found = await getAsset(id)
    if (!found || found.meta.ext !== ext) return res.status(404).end()
    res.set('Content-Type', found.meta.mime)
    res.set('Cache-Control', 'public, max-age=31536000, immutable')
    res.set('X-Content-Type-Options', 'nosniff')
    /* Fonts load with CORS from sandboxed frames with opaque origins.
       Assets are public by unguessable id. */
    res.set('Access-Control-Allow-Origin', '*')
    /* svg can script when opened as a document — neuter it; <img> embeds
       are unaffected */
    if (found.meta.mime === 'image/svg+xml')
      res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'")
    if (req.query.download !== undefined) res.set('Content-Disposition', `attachment; filename="${id}.${ext}"`)
    res.send(found.buf)
  } catch (e) {
    reportError(e, { where: 'assets.read', req })
    res.status(500).json({ error: e instanceof Error ? e.message : 'asset fetch failed' })
  }
})

/* Curated background library (server/backgrounds.ts): /bg/<id>.webp and  */
/* /bg/<id>-t.webp straight from object storage. Public and immutable —  */
/* the catalog is checked in, the bytes are put there by the import      */
/* script and never rewritten under the same id.                         */
app.get('/bg/:file', async (req, res) => {
  const key = backgrounds.keyForFile(req.params.file)
  if (!key) return res.status(404).end()
  try {
    const buf = await storage.getObject(key)
    if (!buf) return res.status(404).end()
    res.set('Content-Type', 'image/webp')
    res.set('Cache-Control', 'public, max-age=31536000, immutable')
    res.set('X-Content-Type-Options', 'nosniff')
    res.send(buf)
  } catch (e) {
    reportError(e, { where: 'backgrounds.read', req })
    res.status(500).json({ error: e instanceof Error ? e.message : 'background fetch failed' })
  }
})

/* search_icons' icons from Doop's origin (server/iconProxy.ts) */
app.get('/icons/iconify/:prefix/:file', (req, res) => void serveIcon(req, res))
/* search_images' photos from Doop's origin (server/photoProxy.ts) */
app.get('/photos/pexels/:file', (req, res) => void servePhoto(req, res))

/* ------------------------------------------------------------------ */
/* One-time asset uploads: the upload_asset MCP tool mints a ticket and */
/* the agent curls the file here (curl -T file /u/<token>), so bytes    */
/* go disk -> doop without ever passing through the model. Mounted      */
/* before express.json — the body IS the file. The token is the         */
/* capability: unguessable, single-use, 15-minute TTL.                  */
/* ------------------------------------------------------------------ */

/* A font ticket's command ends the URL with a slash, so curl appends the
   local file name (/u/<token>/Oxanium-Light.ttf) and the library keeps it. */
app.put<{ token: string; name?: string }>(['/u/:token', '/u/:token/:name'], async (req, res) => {
  const token = req.params.token ?? ''
  const ticket = beginTicketUpload(token)
  if (!ticket)
    return res
      .status(410)
      .json({ error: 'invalid, expired or already-used upload ticket — request a new one via the upload_asset tool' })
  let success = false
  try {
    /* on any early rejection, destroy the request stream — otherwise curl
       keeps sending a body nobody reads and the connection deadlocks */
    const font = ticket.kind === 'font'
    const imageCap = uploadCap({ canvasId: ticket.canvasId, userId: ticket.ownerId })
    const cap = font ? MAX_FONT_BYTES : imageCap.bytes
    const tooBig = font ? `file exceeds the ${cap / 1024 / 1024} MB limit` : imageCap.exceeded
    if (Number(req.headers['content-length'] || 0) > cap) {
      res.status(413).json({ error: tooBig })
      req.destroy()
      return
    }
    const chunks: Buffer[] = []
    let total = 0
    for await (const chunk of req) {
      total += (chunk as Buffer).length
      if (total > cap) {
        res.status(413).json({ error: tooBig })
        req.destroy()
        return
      }
      chunks.push(chunk as Buffer)
    }
    if (font) {
      if (!ticket.ownerId) return res.status(400).json({ error: 'fonts are added by a signed-in account' })
      const added = await addCanvasFont(
        ticket.canvasId,
        { id: ticket.ownerId, name: ticket.uploadedBy },
        Buffer.concat(chunks),
        req.params.name ?? 'font',
      )
      success = true
      return res.json(uploadedFontResult(added))
    }
    const asset = await createAsset(
      Buffer.concat(chunks),
      { canvasId: ticket.canvasId, ownerId: ticket.ownerId, uploadedBy: ticket.uploadedBy },
      imageCap,
    )
    success = true
    const url = `${env.BETTER_AUTH_URL}/a/${asset.id}.${asset.ext}`
    res.json({
      ok: true,
      url,
      mime: asset.mime,
      size_bytes: asset.size,
      usage: `<img src="${url}" alt="">`,
      note: 'Permanent public URL — reference it in frame HTML.',
    })
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : 'upload failed' })
  } finally {
    endTicketUpload(token, success)
  }
})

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

const FRAME_HOLDERS = ['frame', 'frames', 'canvas'] as const

function isFrameWithHtml(value: object): value is Frame {
  const frame = value as Partial<Frame>
  return typeof frame.id === 'string' && typeof frame.canvasId === 'string' && carriesHtml(value as Frame)
}

/** An answer with every frame in it composed: a frame, a list of frames, or an object
 *  holding them under `frame`, `frames` or `canvas`. The answer itself when it has none. */
function withComposedFrames(body: unknown, depth = 0): unknown {
  if (Array.isArray(body)) {
    const items: unknown[] = body.map((item) => withComposedFrames(item, depth + 1))
    return items.some((item, i) => item !== body[i]) ? items : body
  }
  if (!body || typeof body !== 'object' || depth > 3) return body
  if (isFrameWithHtml(body)) return composedFrame(body, { partial: actions.isFrameStreaming(body.id) })
  let next: Record<string, unknown> | undefined
  for (const key of FRAME_HOLDERS) {
    const held = (body as Record<string, unknown>)[key]
    if (held === undefined) continue
    const composed = withComposedFrames(held, depth + 1)
    if (composed !== held) next = { ...(next ?? (body as Record<string, unknown>)), [key]: composed }
  }
  return next ?? body
}

/* Every route naming a canvas, frame or comment gets the frame HTML its
   handler reads loaded before it runs (store.loadPages), so handlers keep
   reading the store synchronously, and the canvas held until the response is
   done, so a handler awaiting something slow (an import, a render) keeps it.
   A frame's routes load the frame's page and the canvas's component mains
   (store.loadForFrames); a canvas's routes load the whole canvas, except the
   ones below that read no frame HTML or name the frames they work on, so
   opening and editing one page of a large canvas never reads the others.
   Behind the session gate, so only a signed-in request can bring a canvas
   into memory. */
/** What a route reads: loaded before it runs, and held (`scope`) until its response is done. */
type LoadTarget = { canvasId: string; load: () => Promise<unknown>; scope?: HoldScope }

const wholeCanvas = (canvasId: string): LoadTarget => ({ canvasId, load: () => store.load(canvasId), scope: 'all' })

const framesOfCanvas = (canvasId: string, frameIds: readonly string[]): LoadTarget => ({
  canvasId,
  load: () => store.loadForFrames(canvasId, frameIds),
  scope: store.framesScope(canvasId, frameIds),
})

/** No frame HTML, but what is kept with an open canvas (its agent tasks): every route may read
 *  that (store.loadContent). Nothing is held: no page is read for it. */
const contentOf = (canvasId: string): LoadTarget => ({ canvasId, load: () => store.loadContent(canvasId) })

function loadFirst(
  target: (req: express.Request) => LoadTarget | undefined | Promise<LoadTarget | undefined>,
): express.RequestHandler {
  return (req, res, next) => {
    const load = (found: LoadTarget | undefined) => {
      if (!found) return next()
      found.load().then(() => {
        if (found.scope) res.once('close', store.hold(found.canvasId, found.scope))
        next()
      }, next)
    }
    const found = target(req)
    if (found instanceof Promise) found.then(load, next)
    else load(found)
  }
}

/** Canvas routes that read no frame HTML: only what is kept with the open canvas is loaded for them. */
const HTML_FREE_CANVAS_ROUTES: readonly [method: string, path: RegExp][] = [
  ['GET', /^\/(activity|agents|fonts|members|component-libraries|components\/[^/]+\/revisions)$/],
  ['PUT', /^\/(thumbnail|guides\/[^/]+|pages\/[^/]+\/(background|flow-start))$/],
  ['DELETE', /^\/guides\/[^/]+$/],
  /* a canvas comment is pinned to a page point; a copy reads its own page (store.duplicatePage) */
  ['POST', /^\/(comments|pages\/[^/]+\/duplicate)$/],
]

/** What a canvas route reads: nothing, the frames it names, the page it draws
 *  on, or (any other route) the whole canvas. */
function canvasRouteTarget(req: express.Request): LoadTarget | undefined {
  const canvasId = String(req.params.id)
  const canvas = store.getCanvas(canvasId)
  if (!canvas) return undefined
  if (HTML_FREE_CANVAS_ROUTES.some(([method, path]) => req.method === method && path.test(req.path)))
    return contentOf(canvasId)
  const body: unknown = req.body
  /* a ticket for the actor: the frame the browser is about to edit there, so
     the server follows the actor with that frame known (store.loadForFrames).
     A request naming no frame (a browser from before) loads the canvas whole */
  const ticketFrame = req.query.frameId
  if (req.method === 'GET' && req.path === '/actor' && typeof ticketFrame === 'string') {
    if (store.getFrame(ticketFrame)?.canvasId === canvasId) return framesOfCanvas(canvasId, [ticketFrame])
  }
  if (req.method === 'POST' && req.path === '/frames') {
    const named = (body as { pageId?: unknown } | undefined)?.pageId
    const pageId = typeof named === 'string' ? named : canvasPages(canvas)[0]!.id
    return { canvasId, load: () => store.loadForPage(canvasId, pageId), scope: store.pageScope(canvasId, pageId) }
  }
  if (req.method === 'PUT' && req.path === '/stack') {
    const writes = (body as { frames?: unknown } | undefined)?.frames
    const ids = Array.isArray(writes)
      ? writes.flatMap((w: { id?: unknown }) => (typeof w?.id === 'string' ? [w.id] : []))
      : []
    return framesOfCanvas(canvasId, ids)
  }
  return wholeCanvas(canvasId)
}

/** What a frame route reads: the frame's page and the component mains, except
 *  a deletion (a deleted main's component looks for it in every frame) and the
 *  instance routes (they work across the canvas), which load it whole. */
function frameRouteTarget(req: express.Request): LoadTarget | undefined {
  const frameId = String(req.params.id)
  const canvasId = store.getFrame(frameId)?.canvasId
  if (!canvasId) return undefined
  if ((req.method === 'DELETE' && req.path === '/') || req.path.startsWith('/instances')) return wholeCanvas(canvasId)
  return framesOfCanvas(canvasId, [frameId])
}

/** What a comment route reads: the frame it is pinned to and the frame a
 *  move takes it to (an element's id is stamped there). A canvas comment reads none.
 *  Finding the comment reads its canvas's comments when they are not in memory. */
async function commentRouteTarget(req: express.Request): Promise<LoadTarget | undefined> {
  const comment = await actions.comment(String(req.params.id))
  if (!comment) return undefined
  const canvasId = comment.canvasId
  const moveTo = (req.body as { frameId?: unknown } | undefined)?.frameId
  const frameIds = [comment.frameId, moveTo].filter(
    (id): id is string => typeof id === 'string' && store.getFrame(id)?.canvasId === canvasId,
  )
  if (!frameIds.length) return contentOf(canvasId)
  return framesOfCanvas(canvasId, frameIds)
}

app.use('/api/canvases/:id', loadFirst(canvasRouteTarget))
app.use('/api/frames/:id', loadFirst(frameRouteTarget))
app.use('/api/comments/:id', loadFirst(commentRouteTarget))

/* Home's push channel: tells an open dashboard its canvas list changed */
app.get('/api/me/events', userEvents.subscribe)

app.get('/api/me', async (req, res) => {
  const { id, name, email, image } = req.user!
  res.json({
    id,
    name,
    email,
    image: avatarUrl(image),
    admin: isAdmin(req.user),
    /* 'team' while a member of a live paid workspace — the account menu's plan line */
    plan: workspaces.planFor(id),
    /* whether this server sells plans at all: no Upgrade anywhere without it */
    billing: billing.billingEnabled(),
    /* whether a note from the Feedback button has somewhere to go */
    feedback: productFeedbackEnabled(),
    /* whether the sign-in email can be changed: its links need somewhere to go */
    emailChange: emailChangeAvailable(),
    /* the SPA cannot infer this: impersonation swaps the session cookie
       outright, so everything else on this response describes the person
       being viewed, not the admin doing the viewing */
    impersonating: req.impersonatedBy ? { byName: (await getUserName(req.impersonatedBy)) ?? 'an admin' } : undefined,
  })
})

/* the Feedback button: a person's note, emailed to FEEDBACK_EMAIL */
app.use('/api/product-feedback', productFeedbackRouter)

/* The profile photo: raw image bytes in, the face's URL out. Rooms the
   person is in see the new face at once; the session the browser holds is
   re-read by the page, since better-auth serves it from the row. */
app.post('/api/me/avatar', express.raw({ type: () => true, limit: MAX_AVATAR_BYTES + 1024 }), async (req, res) => {
  try {
    const image = await setAvatar(req.user!.id, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0))
    refreshPresenceImage(req.user!.id, image)
    res.json({ image })
  } catch (e) {
    if (e instanceof AvatarInputError) res.status(400).json({ error: e.message })
    else {
      reportError(e, { where: 'avatar.upload', req })
      res.status(500).json({ error: 'the photo could not be saved — try again' })
    }
  }
})

app.delete('/api/me/avatar', async (req, res, next) => {
  try {
    await clearAvatar(req.user!.id)
    refreshPresenceImage(req.user!.id, undefined)
    res.json({ ok: true })
  } catch (e) {
    next(e)
  }
})

/* The consent page (/oauth/consent) is opened by the provider with the authorize request in
   its query string, signed. The page sends that string back as `oauth_query`: the client's name
   is read from it once the signature checks (server/mcpOAuth.ts), never from a name or id the
   page supplies, and the answer is recorded for the account whose session asks. */
const CONSENT_EXPIRED = 'This connection request has expired. Start again from your agent.'

app.get('/api/mcp-consent', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store')
    const query = typeof req.query.oauth_query === 'string' ? req.query.oauth_query : ''
    const client = await consentClient(query, (await auth.$context).secret)
    if (!client) return res.status(404).json({ error: CONSENT_EXPIRED })
    res.json(client)
  } catch (error) {
    next(error)
  }
})

app.post('/api/mcp-consent', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'no-store')
    if (typeof req.body?.accept !== 'boolean') return res.status(400).json({ error: 'Choose whether to connect.' })
    const query = typeof req.body.oauth_query === 'string' ? req.body.oauth_query.replace(/^\?/, '') : ''
    if (!(await consentClient(query, (await auth.$context).secret)))
      return res.status(404).json({ error: CONSENT_EXPIRED })
    const result = await auth.api.oauth2Consent({
      headers: fromNodeHeaders(req.headers),
      body: { accept: req.body.accept, oauth_query: query },
    })
    res.json({ redirectURI: result.url })
  } catch (error) {
    next(error)
  }
})

/* Canvas access on the REST surface: resolve the canvas (or the frame's
   canvas) and check the caller's role against what the route needs before
   touching anything — 'view' for reads, 'comment' for comment threads,
   'edit' for every other write. `need` is required on purpose: a route
   that forgets it does not compile, rather than defaulting open.
   Both helpers write the error response themselves and return null. */
/** The signed-in person as the actor of a REST write. The name is the
 *  account's, never the body's; the body's `actor.clientId` is kept, since it
 *  is only the browser tab's presence token, which lets the room tell that
 *  tab's own writes from everyone else's (the remote-edit flash). */
function userActor(req: express.Request) {
  const clientId = req.body?.actor?.clientId
  return actions.resolveActor({
    name: req.user!.name,
    kind: 'user',
    clientId: typeof clientId === 'string' ? clientId.slice(0, 64) : undefined,
  })
}

/** The canvas, once the caller's role on it (read from the database) allows `need`; otherwise
 *  null, with the refusal answered. */
async function requireCanvas(req: express.Request, res: express.Response, canvasId: string, need: CanvasRole) {
  const c = store.getCanvas(canvasId)
  if (!c) {
    res.status(404).json({ error: 'not found' })
    return null
  }
  if (!(await checkRole(req, res, c, need))) return null
  /* the canvas as it is now: one deleted while its access was read is gone */
  const current = store.getCanvas(canvasId)
  if (!current) res.status(404).json({ error: 'not found' })
  return current ?? null
}

async function checkRole(req: express.Request, res: express.Response, canvas: Canvas, need: CanvasRole) {
  const role = await canvasRole(req.user!.id, canvas)
  if (!role) {
    res.status(403).json({ error: 'this canvas is private — ask the owner for access' })
    return false
  }
  if (!roleAllows(role, need)) {
    res.status(403).json({ error: ROLE_DENIED[need], role })
    return false
  }
  return true
}

const ROLE_DENIED: Record<CanvasRole, string> = {
  view: 'this canvas is private — ask the owner for access',
  comment: 'you can view this canvas but not comment — ask the owner for access',
  edit: 'you can view this canvas but not edit it — ask the owner for edit access',
}

/* An @mention hands the resident agent a command that changes frames, so a
   comment-only visitor may comment but not mention an agent: otherwise the
   agent would make the edits the link withholds. Answers the 403 itself. */
async function refuseAgentMention(req: express.Request, res: express.Response, canvasId: string, text: string) {
  const canvas = store.getCanvas(canvasId)
  if (!mentionedRole(text, rosterFor(canvas)) || (canvas && (await canEditCanvas(req.user!.id, canvas)))) return false
  res.status(403).json({ error: 'asking an agent to change the canvas needs edit access' })
  return true
}

async function requireFrame(
  req: express.Request,
  res: express.Response,
  frameId: string,
  need: CanvasRole,
  expectedUpdatedAt?: unknown,
) {
  const found = store.getFrame(frameId)
  const c = found && store.getCanvas(found.canvasId)
  if (!found) {
    res.status(404).json({ error: 'frame not found' })
    return null
  }
  if (!c) {
    res.status(403).json({ error: 'this canvas is private — ask the owner for access' })
    return null
  }
  if (!(await checkRole(req, res, c, need))) return null
  /* the frame as it is once its access was read */
  const frame = store.getFrame(frameId)
  if (!frame) {
    res.status(404).json({ error: 'frame not found' })
    return null
  }
  if (expectedUpdatedAt !== undefined) {
    if (typeof expectedUpdatedAt !== 'number' || !Number.isSafeInteger(expectedUpdatedAt) || expectedUpdatedAt < 0) {
      res.status(400).json({ error: 'expectedUpdatedAt must be a nonnegative integer' })
      return null
    }
    /* a quick answer: the write checks the version again as it lands */
    if (frame.updatedAt !== expectedUpdatedAt) {
      res.status(409).json({ error: FRAME_CHANGED, frame })
      return null
    }
  }
  return frame
}

app.use('/api/local-agent', localAgentRouter)
app.use('/api/image-descriptions', imageDescriptions.imageDescriptionsRouter)
app.use('/api/notifications', notificationsRouter)
app.use('/api/webhooks', webhooksRouter)
app.use('/api/fonts', fontsRouter)
app.use('/api/agents', customAgentsRouter)
app.use('/api/skills', skillsRouter)

/* the custom agents a canvas's team has: its workspace's, or its owner's (the
   automation editor asks for a step's canvas) */
app.get('/api/canvases/:id/agents', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'view')
  if (canvas) res.json(teamOfCanvas(canvas))
})

/* the font library a canvas designs with: its workspace's, or its owner's */
app.get('/api/canvases/:id/fonts', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'view')
  if (canvas) res.json(fontsForCanvas(canvas))
})
/* the skills a request on this canvas can name, for the /handle menu. Only
   an editor can ask an agent for work (refuseAgentMention turns a commenter's
   @mention away), so the route needs edit; it sends handles and descriptions,
   never bodies.
   `addIn` is the scope this viewer may add a skill to (a member's workspace,
   an owner's own), else null. */
app.get('/api/canvases/:id/skills', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'edit')
  if (!canvas) return
  const userId = req.user?.id
  const addIn: AgentScope | null = !userId
    ? null
    : canvas.workspaceId
      ? workspaces.isWorkspaceMember(canvas.workspaceId, userId)
        ? { workspaceId: canvas.workspaceId }
        : null
      : canvas.ownerId === userId
        ? { personal: true }
        : null
  res.json({
    skills: skillsForCanvas(canvas).map(({ handle, description }) => ({ handle, description })),
    addIn,
  } satisfies CanvasSkills)
})
app.use('/api/admin', adminRouter)
app.use('/api/community', communityRouter)
app.use('/api/automations', automationsRouter)
app.use('/api/integrations', integrationsRouter)
app.use('/api/workspaces', workspaces.workspacesRouter)
app.use('/api/workspaces', folderRouter)
app.use('/api/live-activities', liveActivitiesRouter)
startLiveActivityDelivery()
app.use('/api/billing', billing.billingRouter)

/* free-tier meter for the resident team: {used, limit, connected, byoModel} */
app.get('/api/agent-allowance', (req, res) => {
  allowance
    .getAllowance(req.user!.id)
    .then((a) => res.json(a))
    .catch((error: unknown) => {
      reportError(error, { where: 'agent_allowance.read', req })
      res.status(500).json({ error: 'allowance unavailable' })
    })
})

/* the connections the composer may send a task to, and the Settings default */
app.get('/api/agent-runners', (req, res) => {
  listRunners(req.user!.id)
    .then((runners) => res.json(runners))
    .catch((error: unknown) => {
      reportError(error, { where: 'agent_runners.list', req })
      res.status(500).json({ error: 'runners unavailable' })
    })
})

/* which connection comments, @mentions and automations run on; it has to be
   one that is connected and on right now */
app.put('/api/agent-runners/default', async (req, res) => {
  const provider: unknown = req.body?.provider
  if (!isRunnerProvider(provider)) return res.status(400).json({ error: 'unknown connection' })
  try {
    const userId = req.user!.id
    const local = localAgentKindOf(provider)
    const account = isLocalProvider(provider) ? null : await modelAccounts.getAccount(userId, provider)
    const usable =
      local === 'claude'
        ? (await getLocalAgentPreference(userId)).enabled
        : local
          ? (await getCliAgentPreferences(userId))[local].enabled
          : account?.enabled && modelAccounts.runsAgent(account)
    if (!usable) return res.status(400).json({ error: 'connect and switch that on first' })
    await setStoredDefault(userId, provider)
    res.json(await accountsView(userId))
    wakeUserWork(userId)
  } catch (error) {
    reportError(error, { where: 'agent_runners.set_default', req })
    res.status(500).json({ error: 'could not change the default' })
  }
})

app.use('/api/model-account', modelAccountsRouter)
app.use('/api/custom-providers', customProvidersRouter)

/* ---- which image model generate_image draws with (the shared registry;
   entries the payer cannot run are shown but disabled) */

app.get('/api/image-model', (req, res) => {
  imageModelAvailability(req.user!.id)
    /* whether the card may offer to add an image provider of one's own */
    .then((models) => res.json({ models, customProviders: customProvidersEnabled() }))
    .catch((error: unknown) => {
      reportError(error, { where: 'image_model.read', req })
      res.status(500).json({ error: 'image models unavailable' })
    })
})

app.put('/api/image-model', async (req, res) => {
  try {
    const model = String(req.body?.model ?? '')
    const models = await imageModelAvailability(req.user!.id)
    const entry = models.find((m) => m.id === model)
    if (!entry) throw new Error('unknown image model')
    if (!entry.available) throw new Error('that image model is not available on your account or this server')
    await setImagePref(req.user!.id, model)
    res.json({ models: await imageModelAvailability(req.user!.id), customProviders: customProvidersEnabled() })
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : 'could not change the image model' })
  }
})

/* ---- Agent keys: account-scoped bearer credentials for /mcp, the headless
   agent path (see server/agentKeys.ts). The secret appears exactly once, in
   the create response; the list carries only each key's start. The /api
   session gate above means impersonating admins can look but not mint. */

app.get('/api/agent-keys', async (req, res) => {
  res.json(await agentKeys.listAgentKeys(req.user!.id))
})

app.post('/api/agent-keys', async (req, res) => {
  const key = await agentKeys.createAgentKey(req.user!.id, String(req.body?.name ?? ''))
  if (!key) return res.status(400).json({ error: 'agent key limit reached — revoke one you no longer use' })
  res.json(key)
})

app.delete('/api/agent-keys/:id', async (req, res) => {
  if (!(await agentKeys.deleteAgentKey(req.user!.id, req.params.id)))
    return res.status(404).json({ error: 'agent key not found' })
  res.json({ ok: true })
})

/* ---- Connected agents: the MCP clients this person authorized over OAuth
   (server/mcpConnections.ts). Disconnect deletes the client's tokens and
   consent for this account only; the next /mcp call it makes is refused. */

app.get('/api/mcp-connections', async (req, res) => {
  res.json(await mcpConnections.listMcpConnections(req.user!.id))
})

app.delete('/api/mcp-connections/:clientId', async (req, res) => {
  if (!(await mcpConnections.disconnectMcpClient(req.user!.id, req.params.clientId)))
    return res.status(404).json({ error: 'connected agent not found' })
  res.json({ ok: true })
})

app.get('/api/canvases', async (req, res) => {
  const list = await listedCanvasesFor(req.user!.id)
  /* the people on each canvas (owner first, then invited members) resolve
     to names in one query — the home tiles wear them as an avatar stack */
  const peopleIds = new Set(list.flatMap(({ people }) => people))
  const [rows, work] = await Promise.all([
    peopleIds.size
      ? db
          .select({ id: authSchema.user.id, name: authSchema.user.name, image: authSchema.user.image })
          .from(authSchema.user)
          .where(inArray(authSchema.user.id, [...peopleIds]))
      : [],
    actions.agentWorkOf(list.map(({ meta }) => meta.id)),
  ])
  const users = new Map<string, { name: string; image: string | null }>(rows.map((r) => [r.id, r]))
  res.json(
    list.map(({ meta: c, people }) => {
      const { agents, active } = work.get(c.id) ?? { agents: [], active: [] }
      return {
        ...c,
        people: people.map((id) => ({
          id,
          name: users.get(id)?.name ?? 'Unknown',
          image: avatarUrl(users.get(id)?.image),
        })),
        agents: agents.slice(0, 8),
        activeTasks: activeAgentTasks(active),
      }
    }),
  )
})

/* A workspace canvas needs membership and a workspace that may still grow —
   the 402 is what every client turns into the upgrade modal. */
function requireGrowableWorkspace(req: express.Request, res: express.Response, workspaceId: string) {
  const ws = workspaces.getWorkspace(workspaceId)
  if (!ws || !workspaces.isWorkspaceMember(ws.id, req.user!.id)) {
    res.status(404).json({ error: 'workspace not found' })
    return null
  }
  if (!workspaces.isActive(ws)) {
    workspaces.planRequired(res, ws)
    return null
  }
  return ws
}

/* Where a new canvas of this person's goes when they name no workspace: their
   personal space, unless a workspace of theirs keeps every canvas (personal
   canvases off). Null when the answer was sent (two such workspaces, or one
   that cannot grow). */
function newCanvasHome(req: express.Request, res: express.Response): { workspaceId?: string } | null {
  const home = workspaces.personalCanvasHome(req.user!.id)
  if (home === 'ambiguous') {
    res.status(400).json({
      error: 'personal_canvases_off',
      message: 'your workspaces keep every canvas: say which workspace this one goes in',
    })
    return null
  }
  if (!home) return {}
  return requireGrowableWorkspace(req, res, home.workspaceId) ? home : null
}

app.post('/api/canvases', async (req, res) => {
  const name = String(req.body?.name || 'Untitled canvas')
  const folderId = typeof req.body?.folderId === 'string' ? req.body.folderId : undefined
  const folder = folderId ? folders.getFolder(folderId) : undefined
  if (folderId && !folder) return res.status(404).json({ error: 'folder not found' })
  const named = typeof req.body?.workspaceId === 'string' ? req.body.workspaceId : folder?.workspaceId
  const place = named ? { workspaceId: named } : newCanvasHome(req, res)
  if (!place) return
  const { workspaceId } = place
  if (workspaceId && !requireGrowableWorkspace(req, res, workspaceId)) return
  if (folder && (folder.workspaceId !== workspaceId || !(await mayFileIn(req.user!.id, folder.workspaceId, folder.id))))
    return res.status(403).json({ error: 'you cannot add canvases to that folder' })
  res.json(withWireComponents(await store.createStoredCanvas(name, req.user!.id, workspaceId, folder?.id)))
})

app.post('/api/canvases/:id/duplicate', async (req, res) => {
  const source = store.getCanvas(req.params.id)
  if (!source) return res.status(404).json({ error: 'not found' })
  if (!(await hasDurableCanvasAccess(req.user!.id, source))) return res.status(403).json({ error: 'access denied' })
  /* a copy stays beside its source (its folder, or the workspace's top level)
     when the copier is a member who may add there and the workspace may still
     take canvases; otherwise it goes where their new canvases go */
  const sourceWs = source.workspaceId ? workspaces.getWorkspace(source.workspaceId) : undefined
  const besideSource =
    sourceWs && workspaces.isActive(sourceWs) && (await mayFileIn(req.user!.id, sourceWs.id, source.folderId))
      ? { workspaceId: sourceWs.id, ...(source.folderId ? { folderId: source.folderId } : {}) }
      : undefined
  /* a folder's canvas copied by someone who cannot add to that folder (invited
     to the one canvas) goes nowhere more people see it than the folder lets:
     their personal space, or, where their workspace keeps every canvas, nowhere */
  const outOfFolder = !besideSource && !!sourceWs && !!source.folderId
  if (outOfFolder && workspaces.personalCanvasHome(req.user!.id) !== null)
    return res.status(403).json({
      error: 'folder_copy_refused',
      message: 'this canvas is in a folder you cannot add to, and your workspace keeps every canvas',
    })
  const place = besideSource ?? (outOfFolder ? {} : newCanvasHome(req, res))
  if (!place) return
  try {
    const copy = await store.duplicateCanvas(source.id, req.user!.id, req.user!.name, place)
    res.json(copy && withWireComponents(copy))
  } catch (error) {
    reportError(error, { where: 'canvas.duplicate', req })
    res.status(500).json({ error: 'could not duplicate canvas' })
  }
})

app.get('/api/canvases/:id', async (req, res) => {
  const found = store.getCanvas(req.params.id)
  if (!found) return res.status(404).json({ error: 'not found' })
  /* the caller's own role rides along, so the editor knows to go read-only: one read for both */
  const { role, approver } = await canvasAccessFor(req.user!.id, found)
  if (!role) return res.status(403).json({ error: ROLE_DENIED.view })
  const c = store.getCanvas(req.params.id)
  if (!c) return res.status(404).json({ error: 'not found' })
  res.json({ ...withWireComponents(c), role, approver, landingPageId: landingPageOf(c), team: teamOfCanvas(c) })
})

/* A workspace's admins can keep its canvases to the team (Workspace → General →
   Link sharing): no share link for anyone, no Community listing. */
const LINK_SHARING_OFF = 'this workspace’s admins have turned off sharing outside the workspace'

/* Community gallery listing — the owner's call alone, like link access.
   PUT both lists and re-describes; DELETE takes it down. */

app.put('/api/canvases/:id/publish', async (req, res) => {
  const c = await requireCanvas(req, res, req.params.id, 'edit')
  if (!c) return
  if (!(await ownsCanvas(req.user!.id, c)))
    return res.status(403).json({ error: 'only the owner can publish a canvas' })
  if (!workspaces.linkSharingAllowed(c.workspaceId))
    return res.status(403).json({ error: LINK_SHARING_OFF, code: 'link_sharing_off' })
  if (!publishableFrames(c).length) return res.status(400).json({ error: 'add a frame before publishing' })
  const listing = parseListing(req.body)
  if (typeof listing === 'string') return res.status(400).json({ error: listing })
  /* stored before it answers: the gallery lists from the rows */
  const published = await store.listCanvas(c.id, listing)
  if (!published) return res.status(404).json({ error: 'canvas not found' })
  res.json({ publishedAt: published.publishedAt, description: published.description, category: published.category })
})

app.delete('/api/canvases/:id/publish', async (req, res) => {
  const c = await requireCanvas(req, res, req.params.id, 'edit')
  if (!c) return
  if (!(await ownsCanvas(req.user!.id, c)))
    return res.status(403).json({ error: 'only the owner can unpublish a canvas' })
  if (!(await store.listCanvas(c.id, null))) return res.status(404).json({ error: 'canvas not found' })
  res.json({ ok: true })
})

/* Move a canvas into a workspace (its owner, who must be a member, while it
   may grow) or back out to its owner's personal space (the owner, or a
   workspace admin). Moving is an access change, not an edit: every member
   of the target workspace can open it from now on. */
app.put('/api/canvases/:id/workspace', async (req, res) => {
  const c = await requireCanvas(req, res, req.params.id, 'edit')
  if (!c) return
  const target = req.body?.workspaceId
  if (target !== null && typeof target !== 'string')
    return res.status(400).json({ error: 'workspaceId must be a workspace id or null' })
  if (!(await canManageCanvas(req.user!.id, c)))
    return res.status(403).json({ error: 'only the canvas owner or a workspace admin can move it' })
  if (target === null && c.workspaceId && workspaces.getWorkspace(c.workspaceId)?.personalCanvases === 'off')
    return res.status(403).json({
      error: 'personal_canvases_off',
      message: 'this workspace keeps every canvas: it cannot move to a personal space',
    })
  if (target !== null) {
    if (target === c.workspaceId) return res.json({ ok: true })
    /* an admin's say over a workspace canvas ends at moving it out: re-homing
       it into another workspace — one the owner may not even belong to — is
       the owner's call alone */
    if (c.ownerId !== req.user!.id)
      return res.status(403).json({ error: 'only the canvas owner can move it into a workspace' })
    if (!requireGrowableWorkspace(req, res, target)) return
  }
  /* filed in a workspace that keeps its canvases to the team: the link and
     the gallery listing go in the same write, as they did for the canvases already there */
  const closed = !workspaces.linkSharingAllowed(target ?? undefined) && (!!c.linkAccess || c.publishedAt !== undefined)
  await store.setWorkspace(c.id, target ?? undefined, closed)
  if (closed) afterCommit(() => void sharingClosed(c.id))
  res.json({ ok: true })
})

/* File a canvas in a folder of its workspace, or (null) on its top level.
   Who sees it follows the folder, so it takes the canvas's owner or a workspace
   admin, and the right to add canvases where it goes. */
/* "Set as thumbnail": the frame dashboards preview the canvas by; null resets
   it to the default, the first frame (shared/canvasPreview.ts). */
app.put('/api/canvases/:id/thumbnail', async (req, res) => {
  const c = await requireCanvas(req, res, req.params.id, 'edit')
  if (!c) return
  const frameId: unknown = req.body?.frameId
  if (frameId !== null && typeof frameId !== 'string')
    return res.status(400).json({ error: 'frameId must be a frame id or null' })
  const saved = actions.setCanvasThumbnail(c.id, frameId, userActor(req))
  if (!saved) return res.status(404).json({ error: 'no such frame on this canvas' })
  res.json({ thumbnailFrameId: saved.thumbnailFrameId ?? null })
})

app.put('/api/canvases/:id/folder', async (req, res) => {
  const c = await requireCanvas(req, res, req.params.id, 'edit')
  if (!c) return
  const target: unknown = req.body?.folderId
  if (target !== null && typeof target !== 'string')
    return res.status(400).json({ error: 'folderId must be a folder id or null' })
  if (!c.workspaceId) return res.status(400).json({ error: 'only a workspace canvas goes in a folder' })
  if ((target ?? undefined) === c.folderId) return res.json({ ok: true })
  if (!(await canManageCanvas(req.user!.id, c)))
    return res.status(403).json({ error: 'only the canvas owner or a workspace admin can move it' })
  if (!(await mayFileIn(req.user!.id, c.workspaceId, target ?? undefined)))
    return res.status(403).json({ error: 'you cannot add canvases to that folder' })
  await store.setFolder(c.id, target ?? undefined)
  afterCommit(() => {
    userEvents.notifyUsers(workspaces.workspaceMemberIds(c.workspaceId!), { type: 'canvases' })
  })
  res.json({ ok: true })
})

app.post('/api/canvases/:id/claim', async (req, res) => {
  const c = await store.claimCanvas(req.params.id, req.user!.id)
  if (!c) return res.status(409).json({ error: 'not found or already owned' })
  /* its new team is announced once the room is decided again (store.onAccessChanged) */
  res.json({ ok: true })
})

/* recent activity across all of the user's canvases, for the home dashboard */
app.get('/api/home/activity', async (req, res) => {
  const names = new Map((await canvasesFor(req.user!.id)).map((c) => [c.id, c.name]))
  const items = await persist.readRecentActivity([...names.keys()], 14)
  res.json(items.map((item) => ({ ...item, canvasName: names.get(item.canvasId) ?? '' })))
})

/* a canvas's newest activity lines, for its Activity tab: read from the table when shown, the
   lines that follow reach the room as they happen */
app.get('/api/canvases/:id/activity', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'view')
  if (!canvas) return
  res.json(await persist.readActivity(canvas.id, ACTIVITY_SHOWN))
})

app.delete('/api/canvases/:id', async (req, res) => {
  const c = store.getCanvas(req.params.id)
  if (!c) return res.status(404).json({ error: 'not found' })
  /* only the owner (or an admin of its workspace) may delete; unclaimed
     (legacy) canvases are reachable only by direct link and must be claimed
     before they can be destroyed */
  if (!c.ownerId) return res.status(403).json({ error: 'claim it first' })
  if (!(await canManageCanvas(req.user!.id, c))) return res.status(403).json({ error: 'not yours' })
  await actions.deleteCanvas(c.id)
  res.json({ ok: true })
})

app.patch('/api/canvases/:id', async (req, res) => {
  const c = await requireCanvas(req, res, req.params.id, 'edit')
  if (!c) return
  const { name, linkAccess } = req.body ?? {}
  /* the link policy is the owner's alone — collaborators can rename, not lock */
  if (linkAccess !== undefined) {
    if (!(await ownsCanvas(req.user!.id, c)))
      return res.status(403).json({ error: 'only the owner can change link access' })
    if (!isLinkAccess(linkAccess))
      return res.status(400).json({ error: 'linkAccess must be "none", "view", "comment" or "edit"' })
    if (linkAccess !== 'none' && !workspaces.linkSharingAllowed(c.workspaceId))
      return res.status(403).json({ error: LINK_SHARING_OFF, code: 'link_sharing_off' })
    await store.setLinkAccess(c.id, linkAccess)
  }
  if (typeof name === 'string' && name.trim()) {
    const actor = userActor(req)
    actions.renameCanvas(c.id, name.trim(), actor)
  }
  res.json({ ok: true })
})

/* ------------------------------------------------------------------ */
/* Collaborators: Figma-style invites. The owner invites existing doop */
/* accounts by email; members get full edit access regardless of the   */
/* link setting. Management is owner-only (members may remove          */
/* themselves); the people list is visible to anyone with access.      */
/* ------------------------------------------------------------------ */

app.get('/api/canvases/:id/members', async (req, res) => {
  const c = await requireCanvas(req, res, req.params.id, 'view')
  if (!c) return
  const ids = [...(c.ownerId ? [c.ownerId] : []), ...(c.memberIds ?? [])]
  const rows = ids.length
    ? await db
        .select({
          id: authSchema.user.id,
          name: authSchema.user.name,
          email: authSchema.user.email,
          image: authSchema.user.image,
        })
        .from(authSchema.user)
        .where(inArray(authSchema.user.id, ids))
    : []
  const byId = new Map(rows.map((r) => [r.id, r]))
  res.json(
    ids.map((id) => ({
      userId: id,
      name: byId.get(id)?.name ?? 'Unknown',
      email: byId.get(id)?.email ?? '',
      image: avatarUrl(byId.get(id)?.image),
      owner: id === c.ownerId,
      ...(id === c.ownerId ? {} : { role: c.memberRoles?.[id] ?? 'edit' }),
    })),
  )
})

/* the people a comment may @mention (owner, members, workspace members),
   names and faces only, for the comment field's picker */
app.get('/api/canvases/:id/people', async (req, res) => {
  const c = await requireCanvas(req, res, req.params.id, 'comment')
  if (!c) return
  mentionablePeople(c)
    .then((people) => res.json(people))
    .catch((err: unknown) => {
      reportError(err, { where: 'canvas.people', req })
      res.status(500).json({ error: 'could not list the people on this canvas' })
    })
})

app.post('/api/canvases/:id/members', async (req, res) => {
  const c = await requireCanvas(req, res, req.params.id, 'edit')
  if (!c) return
  if (!(await canManageCanvas(req.user!.id, c)))
    return res.status(403).json({ error: 'only the owner or a workspace admin can invite people' })
  const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : ''
  if (!email) return res.status(400).json({ error: 'email required' })
  const role: unknown = req.body?.role ?? 'edit'
  if (!isCanvasRole(role)) return res.status(400).json({ error: 'role must be view, comment or edit' })
  const [row] = await db
    .select({
      id: authSchema.user.id,
      name: authSchema.user.name,
      email: authSchema.user.email,
      image: authSchema.user.image,
    })
    .from(authSchema.user)
    .where(eq(authSchema.user.email, email))
  if (!row) return res.status(404).json({ error: 'no doop account with that email — ask them to sign up first' })
  if (row.id === c.ownerId) return res.status(400).json({ error: 'the owner already has access' })
  const isNew = !c.memberIds?.includes(row.id)
  if (isNew) {
    await store.addMember(c.id, row.id, req.user!.id, role)
    void emailShare(req.user!, row.id, c)
    userEvents.notifyUsers([row.id], { type: 'canvases' })
  } else await store.setMemberRole(c.id, row.id, role)
  res.json({ userId: row.id, name: row.name, email: row.email, image: avatarUrl(row.image), owner: false, role })
})

/* What one invited person may do on the canvas: view, comment or edit. */
app.patch('/api/canvases/:id/members/:userId', async (req, res) => {
  const c = await requireCanvas(req, res, req.params.id, 'edit')
  if (!c) return
  if (!(await canManageCanvas(req.user!.id, c)))
    return res.status(403).json({ error: 'only the owner or a workspace admin can change what people may do' })
  const role: unknown = req.body?.role
  if (!isCanvasRole(role)) return res.status(400).json({ error: 'role must be view, comment or edit' })
  if (!(await store.setMemberRole(c.id, req.params.userId, role)))
    return res.status(404).json({ error: 'not a collaborator' })
  res.json({ ok: true, role })
})

/* Take someone off the canvas: whoever may invite (its owner, the workspace's
   admins), or the person themselves, leaving */
app.delete('/api/canvases/:id/members/:userId', async (req, res) => {
  const c = await requireCanvas(req, res, req.params.id, 'view')
  if (!c) return
  if (!(await canManageCanvas(req.user!.id, c)) && req.params.userId !== req.user!.id)
    return res.status(403).json({ error: 'only the owner or a workspace admin can remove collaborators' })
  if (!(await store.removeMember(c.id, req.params.userId))) return res.status(404).json({ error: 'not a collaborator' })
  userEvents.notifyUsers([req.params.userId], { type: 'canvases' })
  /* an open tab of theirs stops hearing the room */
  res.json({ ok: true })
})

/* ---- design-sync keys: mint/list/revoke the write-only snippet creds.
   Owner and invited members only — NOT link-edit visitors. A key is a
   durable bearer credential, so someone whose access is only the share
   link must not be able to mint one (or read an existing secret) and
   keep writing frames after the owner turns the link off. */

async function requireDurableCanvas(req: express.Request, res: express.Response, canvasId: string) {
  const c = await requireCanvas(req, res, canvasId, 'view')
  if (!c) return null
  if (!(await hasDurableCanvasAccess(req.user!.id, c))) {
    res.status(403).json({ error: 'sync keys are managed by the owner and invited members' })
    return null
  }
  return c
}

app.get('/api/canvases/:id/sync-keys', async (req, res) => {
  const c = await requireDurableCanvas(req, res, req.params.id)
  if (!c) return
  const keys = await ingest.listSyncKeys(c.id)
  res.json(keys.map((k) => ({ ...k, frames: ingest.syncedFrameCount(c, k.id) })))
})

app.post('/api/canvases/:id/sync-keys', async (req, res) => {
  const c = await requireDurableCanvas(req, res, req.params.id)
  if (!c) return
  const key = await ingest.createSyncKey(c.id, String(req.body?.name ?? ''), req.user!.id)
  res.json({ ...key, frames: 0 })
})

/* the flow map is design insight, not a credential — anyone who can see the
   frames can see how they connect */
app.get('/api/canvases/:id/sync-flow', async (req, res) => {
  const c = await requireCanvas(req, res, req.params.id, 'view')
  if (!c) return
  res.json(await ingest.getSyncFlow(c))
})

app.delete('/api/canvases/:id/sync-keys/:keyId', async (req, res) => {
  if (!(await requireDurableCanvas(req, res, req.params.id))) return
  if (!(await ingest.deleteSyncKey(req.params.id, req.params.keyId)))
    return res.status(404).json({ error: 'sync key not found' })
  res.json({ ok: true })
})

/* ---- GitHub import source: connect a repo, enumerate its screens, land the
   selected ones as frames. Same durable-access rule as sync keys — the
   stored PAT is a standing credential, so link-edit visitors must not be
   able to create or exercise a connection. Tokens never leave the server. */

app.get('/api/canvases/:id/github', async (req, res) => {
  const c = await requireDurableCanvas(req, res, req.params.id)
  if (!c) return
  const connections = await github.listConnections(c.id)
  res.json(
    connections.map((conn) => ({ ...github.connectionInfo(conn), frames: github.importedFrameCount(c, conn.id) })),
  )
})

app.post('/api/canvases/:id/github', async (req, res) => {
  const c = await requireDurableCanvas(req, res, req.params.id)
  if (!c) return
  try {
    /* app mode: a signed pass from the install round-trip stands in for the
       token, binding the GitHub App installation to this canvas */
    let grants: githubApp.InstallationGrant[] | undefined
    if (typeof req.body?.pass === 'string') {
      grants = githubApp.redeemInstallPass(req.body.pass, c.id)
      if (!grants) return res.status(400).json({ error: 'the GitHub install handoff expired — connect again' })
    }
    const conn = await github.createConnection({
      canvasId: c.id,
      repo: String(req.body?.repo ?? ''),
      token: typeof req.body?.token === 'string' ? req.body.token : undefined,
      grants,
      branch: typeof req.body?.branch === 'string' ? req.body.branch : undefined,
      createdBy: req.user!.id,
    })
    res.json({ ...github.connectionInfo(conn), frames: github.importedFrameCount(c, conn.id) })
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : 'could not connect the repository' })
  }
})

/* ---- GitHub App install flow: click Connect on the canvas, pick repos on
   GitHub's install screen, land back on the canvas with a repo picker. The
   signed state/pass pair keeps guessable installation ids from being bound
   to canvases that never started an install (server/githubApp.ts). */

app.get('/api/github/app', (req, res) => {
  res.json({ enabled: githubApp.appEnabled(), slug: githubApp.appSlug() })
})

app.post('/api/canvases/:id/github/app/start', async (req, res) => {
  const c = await requireDurableCanvas(req, res, req.params.id)
  if (!c) return
  if (!githubApp.appEnabled()) return res.status(400).json({ error: 'the GitHub App is not configured' })
  /* authorize first: it finds installations the user already has, so a new
     canvas skips the install screen (see the setup callback) */
  res.json({ url: githubApp.oauthBounceUrl(githubApp.signFindState(c.id, req.user!.id)) })
})

/* "Add repositories on GitHub" from the repo picker: a plain link the
   picker opens in a new tab, straight to the install screen with a state
   for this canvas, so a fresh install on another account returns here too. */
app.get('/api/canvases/:id/github/app/install', async (req, res) => {
  const c = await requireDurableCanvas(req, res, req.params.id)
  if (!c) return
  if (!githubApp.appEnabled()) return res.status(400).json({ error: 'the GitHub App is not configured' })
  res.redirect(githubApp.installUrl(githubApp.signInstallState(c.id, req.user!.id)))
})

/* GitHub's post-install redirect (the app's callback URL, with "request
   user authorization during installation" on). Verifies the state minted at
   start AND that the OAuth code's user actually owns the installation —
   installation ids are guessable, and without the ownership proof a valid
   state could bind someone else's installation. The same user token lists
   the repos GitHub lets THIS user reach through it (an org installation
   covers more than one member may see); that snapshot is what the pass
   stands for. Then swaps state for the pass and returns to the canvas,
   where the import modal shows the repo picker. */
app.get('/api/github/app/setup', async (req, res) => {
  const rawState = String(req.query.state ?? '')
  const code = String(req.query.code ?? '')
  /* failures land back on the canvas with a visible reason — a silent
     homepage redirect reads as "nothing happened" */
  const fail = (canvasId: string, reason: string) =>
    res.redirect(`/c/${encodeURIComponent(canvasId)}?ghError=${encodeURIComponent(reason)}`)
  const succeed = (canvasId: string, grants: githubApp.InstallationGrant[]) =>
    res.redirect(
      `/c/${encodeURIComponent(canvasId)}?ghInstall=${encodeURIComponent(githubApp.issueInstallPass(canvasId, grants))}`,
    )

  /* return leg of Connect's authorize step: the installations this GitHub
     user already has go straight to the repo picker; none, on to install */
  const find = githubApp.verifyFindState(rawState)
  if (find) {
    if (!code) return fail(find.canvasId, 'GitHub authorization was cancelled — connect again when you’re ready')
    try {
      const grants = await githubApp.userAccess(code)
      if (grants?.length) return succeed(find.canvasId, grants)
      if (grants) return res.redirect(githubApp.installUrl(githubApp.signInstallState(find.canvasId, find.userId)))
    } catch {
      /* fall through to the error redirect */
    }
    return fail(find.canvasId, 'GitHub couldn’t confirm your account — try connecting again')
  }

  /* return leg of the already-installed bounce: the authorize round-trip
     produced the code the configure screen didn't */
  const oauth = githubApp.verifyOauthState(rawState)
  if (oauth) {
    try {
      const grants = await githubApp.userAccess(code, [oauth.installationId])
      if (grants?.length) return succeed(oauth.canvasId, grants)
    } catch {
      /* fall through to the error redirect */
    }
    return fail(oauth.canvasId, 'GitHub couldn’t confirm you own that installation — try connecting again')
  }

  const state = githubApp.verifyInstallState(rawState)
  if (!state) return res.redirect('/')
  const installationId = String(req.query.installation_id ?? '')
  if (!/^\d+$/.test(installationId))
    return fail(state.canvasId, 'GitHub sent no installation back — try connecting again')

  /* app already installed on that account: GitHub showed the configure
     screen and returned WITHOUT an OAuth code — bounce through authorize
     (instant for an already-authorized user) purely to get one */
  if (!code) return res.redirect(githubApp.oauthBounceUrl(githubApp.signOauthState(state.canvasId, installationId)))

  try {
    const grants = await githubApp.userAccess(code, [installationId])
    if (grants?.length) return succeed(state.canvasId, grants)
  } catch {
    /* fall through to the error redirect */
  }
  return fail(state.canvasId, 'GitHub couldn’t confirm you own that installation — try connecting again')
})

app.get('/api/canvases/:id/github/app/repos', async (req, res) => {
  const c = await requireDurableCanvas(req, res, req.params.id)
  if (!c) return
  const grants = githubApp.redeemInstallPass(String(req.query.pass ?? ''), c.id)
  if (!grants) return res.status(400).json({ error: 'the GitHub install handoff expired — connect again' })
  res.json(githubApp.listReposAcross(grants))
})

app.delete('/api/canvases/:id/github/:connId', async (req, res) => {
  if (!(await requireDurableCanvas(req, res, req.params.id))) return
  if (!(await github.deleteConnection(req.params.id, req.params.connId)))
    return res.status(404).json({ error: 'connection not found' })
  res.json({ ok: true })
})

app.post('/api/canvases/:id/github/:connId/analyze', async (req, res) => {
  const c = await requireDurableCanvas(req, res, req.params.id)
  if (!c) return
  const conn = await github.getConnection(c.id, req.params.connId)
  if (!conn) return res.status(404).json({ error: 'connection not found' })
  try {
    res.json(await github.analyzeConnection(conn))
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : 'repository analysis failed' })
  }
})

/** Who carries out a repo import's cards, as the import answers it: the Doop
 *  Agent on a model account, the Claude Plan on the person's desktop (online
 *  or not), or the person's own MCP agent, with the client to open it in. */
async function importRunner(userId: string, outside: boolean): Promise<GithubImportRunner> {
  if (outside) return { kind: 'agent', client: await allowance.latestAgentClient(userId) }
  const { default: provider } = await readConnections(userId)
  const local = localAgentKindOf(provider)
  if (local) return { kind: 'plan', online: localAgentRuns.online(userId, local) }
  return { kind: 'doop' }
}

/* one import at a time per repo connection — see the route */
const connectionLocks = new Map<string, Promise<unknown>>()
async function withConnectionLock<T>(connectionId: string, fn: () => Promise<T>): Promise<T> {
  const previous = connectionLocks.get(connectionId) ?? Promise.resolve()
  const run = previous.then(fn, fn)
  const tail = run.catch(() => {})
  connectionLocks.set(connectionId, tail)
  try {
    return await run
  } finally {
    if (connectionLocks.get(connectionId) === tail) connectionLocks.delete(connectionId)
  }
}

app.post('/api/canvases/:id/github/:connId/import', async (req, res) => {
  const c = await requireDurableCanvas(req, res, req.params.id)
  if (!c) return
  // The pilot owns this user's routing. Reject before analysis, metering or
  // queueing instead of accepting cards that its canvas-only harness cannot run.
  if (geminiCloudWorkerFor(req.user!.id)) {
    return res.status(409).json({
      error:
        'Repository imports are unavailable while the Gemini cloud pilot is selected. Ask your operator to disable the pilot, then select a provider that supports repository imports.',
    })
  }
  const conn = await github.getConnection(c.id, req.params.connId)
  if (!conn) return res.status(404).json({ error: 'connection not found' })
  if (!takeImportSlot(req.user!.id)) return res.status(429).json({ error: 'too many imports — wait a minute' })
  /* design-system-only import is the headline flow now — screens optional */
  const designSystem = req.body?.design_system !== false
  const rawScreens = Array.isArray(req.body?.screens) ? (req.body.screens as unknown[]) : []
  if (!rawScreens.length && !designSystem)
    return res.status(400).json({ error: 'pick components or screens, or enable the design-system extraction' })
  try {
    /* the selection is resolved against a manifest computed right now — see
       matchSelection for why the client never dictates paths */
    const { screens, rejected } = rawScreens.length
      ? github.matchSelection((await github.analyzeConnection(conn)).screens, rawScreens)
      : { screens: [], rejected: [] }
    const input = { connectionId: conn.id, repo: conn.repo, screens, designSystem }
    /* plan → gate → queue runs one import at a time per connection, so two
       overlapping imports of the same screens cannot both pass the plan and
       both pay while only one queues */
    const outcome = await withConnectionLock(conn.id, async () => {
      const planned = (await actions.planRepoCards(c.id, input)).length
      const waiting = (await actions.waitingOutsideCards(c.id, req.user!.id)).some(
        (card) => card.payload?.connectionId === conn.id,
      )
      /* nothing new to queue (all rejected, or already on the board) and none
         waiting to hand over costs nothing */
      if (!planned && !waiting) return { cards: [] as string[] }
      /* the import is the Doop Agent's work, card by card — same gate as a card
         typed on the board: a free task, or the requester's own model account */
      const gate = await allowance.consumeResidentTask(req.user!.id)
      if (gate.ok) {
        /* a plan connected since an import queued for their own agent: the
           cards still waiting go to the Doop Agent now */
        const handedOver = await actions.handRepoCardsToDoop(c.id, conn.id, req.user!.id)
        if (!planned) await allowance.refundResidentTask(gate, req.user!.id)
        const cards = planned ? await actions.addRepoCards(c.id, input, req.user!.name, req.user!.id) : []
        return { cards: cards.map((card) => card.id), handedOver }
      }
      /* no Doop Agent plan, but an agent of their own over MCP (Claude Code,
         Codex…): the cards wait for it, the server reads the repo for it */
      if (gate.connected) {
        const cards = planned
          ? await actions.addRepoCards(c.id, { ...input, outside: true }, req.user!.name, req.user!.id)
          : []
        return { cards: cards.map((card) => card.id), outside: true }
      }
      return { limit: gate }
    })
    if (outcome.limit)
      return res
        .status(403)
        .json({ error: 'resident_limit', used: outcome.limit.used, limit: outcome.limit.limit, reason: 'repo-import' })
    res.json({
      cards: outcome.cards,
      rejected,
      runner: await importRunner(req.user!.id, !!outcome.outside),
      ...(outcome.handedOver ? { handedOver: outcome.handedOver } : {}),
    })
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : 'import failed' })
  }
})

/* upsert a named design doc; empty markdown deletes it (same permission
   model as rename: any signed-in user with access) */
/* doc history, newest first — '' markdown rows mark deletions */
app.get('/api/canvases/:id/guidelines/:name/history', async (req, res) => {
  if (!(await requireCanvas(req, res, req.params.id, 'view'))) return
  const rows = await persist.listGuidelineVersions(req.params.id, req.params.name.toLowerCase())
  res.json(rows.map((v) => ({ markdown: v.markdown, savedAt: v.savedAt, savedBy: v.savedBy })))
})

/* design tokens (shared/designTokens.ts): the canvas's CSS custom properties.
   `?format=css|tailwind|md` exports them for a codebase; the default is JSON. */
app.get('/api/canvases/:id/tokens', async (req, res) => {
  if (!(await requireCanvas(req, res, req.params.id, 'view'))) return
  const tokens = store.getTokens(req.params.id)
  const themes = store.getTokenThemes(req.params.id)
  switch (req.query.format) {
    case 'css':
      return res.type('text/css').send(tokensCss(tokens, themes))
    case 'tailwind':
      return res.type('text/css').send(tokensTailwind(tokens, themes))
    case 'md':
      return res.type('text/markdown').send(tokensMarkdown(tokens, themes))
    default:
      return res.json(tokens)
  }
})

/* the token themes (light, dark, …), in display order; a theme that leaves takes its values along */
app.put(
  '/api/canvases/:id/token-themes',
  writeRoute(async (req, res) => {
    if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
    let set: CanvasWriteResults['set-token-themes']
    try {
      set = await runCanvasWrite(req.params.id, {
        type: 'set-token-themes',
        themes: req.body?.themes,
        renames: req.body?.renames,
        actor: userActor(req),
      })
    } catch (e) {
      /* only a refusal of the list itself; anything else is the request's failure (a work
         budget's 422, the error handlers), with its writes undone */
      if (e instanceof actions.TokenThemesError) return res.status(400).json({ error: e.message })
      throw e
    }
    if (!set) return res.status(404).json({ error: 'not found' })
    captureFeature(req.user!.id, 'token_themes_set', 'ui', { canvas_id: req.params.id, theme_count: set.themes.length })
    res.json({ themes: set.themes, tokens: set.tokens })
  }),
)

app.post(
  '/api/canvases/:id/tokens',
  writeRoute(async (req, res) => {
    if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
    const inputs = Array.isArray(req.body?.tokens) ? req.body.tokens : [req.body]
    if (inputs.length > 200) return res.status(400).json({ error: 'at most 200 tokens per request' })
    const written = await runCanvasWrite(req.params.id, {
      type: 'create-tokens',
      tokens: inputs,
      actor: userActor(req),
    })
    if (!written) return res.status(404).json({ error: 'not found' })
    captureTokenResults(req.user!.id, req.params.id, 'ui', written.results)
    res.json({ results: written.results, tokens: written.tokens })
  }),
)

/** One token by name changed, renamed (newName) or deleted, answered with what the write left. */
function tokenEditRoute(
  edit: (req: express.Request<{ id: string; name: string }>) => TokenEdit,
  answer: (result: TokenResult | undefined) => Record<string, unknown>,
) {
  return writeRoute<{ id: string; name: string }>(async (req, res) => {
    if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
    const written = await runCanvasWrite(req.params.id, {
      type: 'set-tokens',
      edits: [edit(req)],
      actor: userActor(req),
    })
    if (!written) return res.status(404).json({ error: 'not found' })
    captureTokenResults(req.user!.id, req.params.id, 'ui', written.results)
    const [result] = written.results
    if (result?.result === 'error') return res.status(400).json({ error: result.message })
    res.json({ ...answer(result), tokens: written.tokens })
  })
}

/* change, rename (newName) or delete (delete: true) one token by name */
app.put(
  '/api/canvases/:id/tokens/:name',
  tokenEditRoute(
    (req) => ({ ...(typeof req.body === 'object' && req.body !== null ? req.body : {}), name: req.params.name }),
    (result) => ({ result }),
  ),
)

app.delete(
  '/api/canvases/:id/tokens/:name',
  tokenEditRoute(
    (req) => ({ name: req.params.name, delete: true }),
    () => ({ ok: true }),
  ),
)

/* the styleguide: the canvas's tokens and its guidelines as one markdown
   document — what a coding agent pulls into a repo as its DESIGN.md */
app.get('/api/canvases/:id/styleguide.md', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'view')
  if (!canvas) return
  const tokens = store.getTokens(req.params.id)
  const themes = store.getTokenThemes(req.params.id)
  const docs = store.getGuidelines(req.params.id)
  const parts = [
    `# ${canvas.name} — styleguide`,
    ...(tokens.length
      ? [
          `## Design tokens\n\nUse these as CSS custom properties (\`var(--name)\`); the Tailwind v4 \`@theme\` block and plain CSS are at \`/api/canvases/${canvas.id}/tokens?format=tailwind|css\`.`,
          tokensMarkdown(tokens, themes),
          '```css\n' + tokensCss(tokens, themes) + '\n```',
        ]
      : []),
    ...docs.map((d) => `## ${actions.guidelineTitle(d)}\n\n${d.markdown}`),
  ]
  res.type('text/markdown').send(parts.join('\n\n') + '\n')
})

app.put('/api/canvases/:id/guidelines/:name', async (req, res) => {
  if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
  const actor = userActor(req)
  const { markdown, x, y, title } = req.body ?? {}
  /* no markdown = metadata patch (position/title): content and history untouched */
  if (markdown === undefined) {
    const patch = {
      ...(x !== undefined || y !== undefined ? { x: Number(x), y: Number(y) } : {}),
      ...(typeof title === 'string' ? { title } : {}),
    }
    if (!actions.patchGuideline(req.params.id, req.params.name, patch, actor))
      return res.status(404).json({ error: 'not found' })
    return res.json({ ok: true })
  }
  try {
    const pos = typeof x === 'number' && typeof y === 'number' ? { x, y } : undefined
    const doc = actions.setGuideline(
      req.params.id,
      req.params.name,
      String(markdown ?? ''),
      actor,
      pos,
      typeof title === 'string' ? title : undefined,
    )
    if (doc === undefined) return res.status(404).json({ error: 'not found' })
    res.json(doc ? { ok: true, doc } : { ok: true, deleted: true })
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : 'invalid doc' })
  }
})

/* design memory: pin/unpin reference frames, accept/dismiss rule proposals */
app.post('/api/canvases/:id/references', async (req, res) => {
  if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
  const actor = userActor(req)
  try {
    const ref = actions.pinReference(req.params.id, String(req.body?.frameId ?? ''), actor)
    if (!ref) return res.status(404).json({ error: 'canvas or frame not found' })
    res.json(ref)
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : 'pin failed' })
  }
})

app.delete('/api/canvases/:id/references/:refId', async (req, res) => {
  if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
  const actor = userActor(req)
  if (!actions.unpinReference(req.params.id, req.params.refId, actor))
    return res.status(404).json({ error: 'reference not found' })
  res.json({ ok: true })
})

app.post('/api/canvases/:id/proposals/:pid', async (req, res) => {
  if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
  const actor = userActor(req)
  const proposal = actions.resolveProposal(req.params.id, req.params.pid, !!req.body?.accept, actor)
  if (!proposal) return res.status(404).json({ error: 'proposal not found' })
  res.json(proposal)
})

/* Browser asset uploads (paste / drop): raw image bytes in, permanent /a/
   URL out. Same createAsset pipeline as the MCP ticket flow — the bytes are
   sniffed for the real type and capped by the plan (5 MB on Free, 100 MB on
   Pro). express.json ignores the image content-type, so express.raw here
   sees the untouched stream; it reads up to the Pro cap and the plan's cap
   is checked after, so a Free upload past 5 MB gets the reason, not a 413. */
app.post(
  '/api/canvases/:id/assets',
  express.raw({ type: () => true, limit: PRO_UPLOAD_BYTES + 1024 }),
  async (req, res) => {
    const c = await requireCanvas(req, res, req.params.id, 'edit')
    if (!c) return
    try {
      const asset = await createAsset(
        Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),
        { canvasId: c.id, ownerId: req.user!.id, uploadedBy: req.user!.name },
        uploadCap({ canvasId: c.id, userId: req.user!.id }),
      )
      /* absolute like the MCP flow: frame HTML renders inside sandboxed
         srcdoc iframes where root-relative URLs don't resolve */
      res.json({ url: `${env.BETTER_AUTH_URL}/a/${asset.id}.${asset.ext}`, mime: asset.mime, size: asset.size })
    } catch (e) {
      res.status(400).json({ error: e instanceof Error ? e.message : 'upload failed' })
    }
  },
)

app.put('/api/canvases/:id/pages', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'edit')
  if (!canvas) return
  const pages = req.body?.pages
  if (
    !Array.isArray(pages) ||
    !pages.length ||
    pages.length > 100 ||
    pages.some(
      (p) =>
        !p ||
        typeof p.id !== 'string' ||
        !p.id.trim() ||
        p.id.length > 100 ||
        typeof p.name !== 'string' ||
        !p.name.trim() ||
        p.name.length > 100,
    ) ||
    new Set(pages.map((p) => p.id)).size !== pages.length
  ) {
    return res.status(400).json({ error: 'Provide 1–100 pages with unique IDs and names of up to 100 characters.' })
  }
  if (!samePages(req.body?.expectedPages, canvasPages(canvas)))
    return res
      .status(409)
      .json({ error: 'Pages changed since you opened them. Please try again.', pages: canvasPages(canvas) })
  const firstId = canvas.pages?.[0]?.id ?? `${canvas.id}:page1`
  if (canvas.frames.some((f) => !pages.some((p) => p.id === (f.pageId ?? firstId)))) {
    return res.status(400).json({ error: 'Move the frames to another page before deleting this page.' })
  }
  const clean = pages.map((p) => ({ id: p.id, name: p.name.trim() }))
  const actor = userActor(req)
  res.json(actions.setCanvasPages(canvas.id, clean, actor))
})

/* a page's own canvas colour (`#rrggbb`); null puts the theme paper back */
app.put('/api/canvases/:id/pages/:pageId/background', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'edit')
  if (!canvas) return
  const color: unknown = req.body?.color
  const background = color === null ? null : normalizePageBackground(color)
  if (color !== null && !background)
    return res.status(400).json({ error: 'color must be a hex colour such as #f5f5f5, or null' })
  if (!canvasPages(canvas).some((p) => p.id === req.params.pageId))
    return res.status(404).json({ error: 'page not found' })
  const actor = userActor(req)
  const pages = actions.setPageBackground(canvas.id, req.params.pageId, background, actor)
  if (pages)
    captureFeature(req.user!.id, 'page_background_changed', 'ui', { canvas_id: canvas.id, cleared: !background })
  res.json(pages)
})

/* the frame a page's prototype flow starts on; null clears it */
app.put('/api/canvases/:id/pages/:pageId/flow-start', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'edit')
  if (!canvas) return
  const frameId: unknown = req.body?.frameId
  if (frameId !== null && typeof frameId !== 'string')
    return res.status(400).json({ error: 'frameId must be a string or null' })
  if (!canvasPages(canvas).some((p) => p.id === req.params.pageId))
    return res.status(404).json({ error: 'page not found' })
  if (frameId !== null) {
    const frame = canvas.frames.find((f) => f.id === frameId)
    if (!frame) return res.status(400).json({ error: `no frame ${frameId} on this canvas` })
    if (framePageId(canvas, frame) !== req.params.pageId)
      return res.status(400).json({ error: 'the start frame must be on the same page' })
  }
  const actor = userActor(req)
  const pages = actions.setFlowStart(canvas.id, req.params.pageId, frameId, actor)
  if (pages)
    captureFeature(req.user!.id, 'prototype_start_set', 'ui', { canvas_id: canvas.id, cleared: frameId === null })
  res.json(pages)
})

/* Ruler guides, one per request so two people dragging different guides
   never overwrite each other. The id is the client's, which lets undo put
   a removed guide back as itself. */
app.put('/api/canvases/:id/guides/:guideId', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'edit')
  if (!canvas) return
  const guide = parseGuide(
    req.params.guideId,
    req.body,
    canvasPages(canvas).map((page) => page.id),
  )
  if (typeof guide === 'string') return res.status(400).json({ error: guide })
  const actor = userActor(req)
  try {
    res.json(actions.setGuide(canvas.id, guide, actor))
  } catch (e) {
    if (e instanceof GuideLimitError) return res.status(400).json({ error: e.message })
    throw e
  }
})

app.delete('/api/canvases/:id/guides/:guideId', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'edit')
  if (!canvas) return
  const actor = userActor(req)
  /* idempotent: a guide a collaborator already removed is just as gone */
  actions.deleteGuide(canvas.id, req.params.guideId, actor)
  res.json({ ok: true })
})

app.post('/api/canvases/:id/pages/:pageId/duplicate', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'edit')
  if (!canvas) return
  if (!canvasPages(canvas).some((page) => page.id === req.params.pageId))
    return res.status(404).json({ error: 'page not found' })
  const actor = userActor(req)
  try {
    const copy = await actions.duplicatePage(canvas.id, req.params.pageId, actor)
    if (!copy) return res.status(404).json({ error: 'page not found' })
    res.json({ page: copy.page, pages: copy.pages, frames: copy.frames })
  } catch (e) {
    if (e instanceof PageLimitError || e instanceof GuideLimitError) return res.status(400).json({ error: e.message })
    reportError(e, { where: 'pages.duplicate', req })
    res.status(500).json({ error: 'Could not duplicate the page. Please try again.' })
  }
})

app.post(
  '/api/canvases/:id/frames',
  writeRoute(async (req, res) => {
    if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
    const body = validated(res, frameCreateSchema, req.body)
    if (!body) return
    const { name, pageId, x, y, width, height, heightMode, html, hidden, locked, z, rotation } = body
    if (pageId !== undefined && !store.getCanvas(req.params.id)?.pages?.some((p) => p.id === pageId))
      return res.status(400).json({ error: 'page not found' })
    const actor = userActor(req)
    /* `hidden`, `locked` and `z` let undo bring a deleted frame back as it was */
    const frame = await runCanvasWrite(req.params.id, {
      type: 'create-frame',
      input: {
        name: String(name || 'Frame'),
        pageId,
        x,
        y,
        width,
        height,
        heightMode,
        html,
        hidden: hidden === true,
        locked: locked === true,
        z,
        rotation: normalizeRotation(rotation),
      },
      actor,
    })
    if (!frame) return res.status(404).json({ error: 'canvas not found' })
    res.json(frame)
  }),
)

/* the Layers panel's stacking order for several frames at once: all of
   them or none */
app.put(
  '/api/canvases/:id/stack',
  writeRoute(async (req, res) => {
    if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
    const writes: unknown = req.body?.frames
    if (
      !Array.isArray(writes) ||
      writes.length === 0 ||
      writes.length > MAX_STACK_WRITES ||
      !writes.every((w) => typeof w?.id === 'string' && Number.isFinite(w?.z))
    )
      return res.status(400).json({ error: 'frames must be a list of { id, z }' })
    const frames = await runCanvasWrite(req.params.id, {
      type: 'restack-frames',
      frames: writes.map((w: StackWrite) => ({ id: w.id, z: w.z })),
      actor: userActor(req),
    })
    if (!frames) return res.status(404).json({ error: 'frame not found' })
    res.json(frames)
  }),
)

app.patch(
  '/api/frames/:id',
  writeRoute(async (req, res) => {
    const current = await requireFrame(req, res, req.params.id, 'edit', req.body?.expectedUpdatedAt)
    if (!current) return
    const body = validated(res, framePatchSchema, req.body)
    if (!body) return
    const { actor: _ignored, expectedUpdatedAt: _version, ...patch } = body
    const actor = userActor(req)
    if (
      patch.pageId !== undefined &&
      !store.getCanvas(store.getFrame(req.params.id)!.canvasId)?.pages?.some((p) => p.id === patch.pageId)
    )
      return res.status(400).json({ error: 'page not found' })
    const allowed = ['name', 'pageId', 'x', 'y', 'width', 'height', 'heightMode', 'html'] as const
    const clean: Record<string, unknown> = {}
    for (const k of allowed) if (patch[k] !== undefined) clean[k] = patch[k]
    /* the eye in the Layers panel: anything but a literal true shows the frame */
    if (patch.hidden !== undefined) clean.hidden = patch.hidden === true
    if (patch.locked !== undefined) clean.locked = !!patch.locked
    /* the stacking order the Layers panel sets */
    if (patch.z !== undefined) clean.z = patch.z
    /* a turn about the centre, stored in (-180, 180]; null or 0 straightens */
    if (patch.rotation !== undefined) clean.rotation = normalizeRotation(patch.rotation)
    // A mode change alone measures before saving. Combined edits refit after the write.
    if (clean.heightMode === 'hug' && current.heightMode !== 'hug' && Object.keys(clean).length === 1) {
      const canvas = store.getCanvas(current.canvasId)!
      const { ifUpdatedAt } = versionCheck(body.expectedUpdatedAt)
      const fitted = await updateFrameMetaWithFit(canvas, current.id, {}, 'height', actor, ifUpdatedAt)
      return fitted.ok ? res.json(fitted.value.frame) : res.status(422).json({ error: fitted.error })
    }
    const frame = await runCanvasWrite(current.canvasId, {
      type: 'write-frame',
      frameId: req.params.id,
      patch: clean,
      actor,
      /* checked above for a quick answer, and again by the host as it writes */
      ...versionCheck(body.expectedUpdatedAt),
    })
    if (!frame) return res.status(404).json({ error: 'frame not found' })
    res.json(frame)
  }),
)

/* Components. Reads are for anyone who can see the canvas; everything else edits it. */
function componentContext(req: express.Request, canvas: Canvas) {
  return { canvas, actor: userActor(req) }
}

/* The REST bodies, typed like the MCP tools' input (the same zod pieces), so a
   malformed field is a 400 and never reaches the engine; `head` is a library
   pull's alone and is not accepted here. */
const componentCreateSchema = z.object({
  name: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  props: z.array(propSchema).optional(),
  code: codeSchema.optional(),
  frameId: z.string().optional(),
  element: z.string().optional(),
  autoProps: z.boolean().optional(),
  html: z.string().optional(),
  css: z.string().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
})
const libraryPublishSchema = z.object({
  components: z.array(z.string().max(200)).max(500).optional(),
})
const componentPatchSchema = z.object({
  name: z.string().max(200).optional(),
  description: z.string().max(2000).optional(),
  props: z.array(propSchema).optional(),
  code: codeSchema.nullable().optional(),
  html: z.string().optional(),
  css: z.string().optional(),
  find: z.string().optional(),
  replace: z.string().optional(),
  expectedRev: z.number().optional(),
})

function canvasOfPath(path: string): string | undefined {
  const [, kind, id] = /^\/api\/(canvases|frames)\/([^/]+)/.exec(path) ?? []
  if (!id) return undefined
  return kind === 'canvases' ? id : store.getFrame(id)?.canvasId
}

const isDefinition = (value: unknown): value is ComponentDef =>
  typeof value === 'object' && value !== null && 'template' in value && 'history' in value

/** A component route's answer as a browser gets it: the definition it hands back, itself or
 *  as `component`, without its earlier revisions (the revisions route lists those). */
function withoutRevisions(result: unknown): unknown {
  if (isDefinition(result)) return wireComponent(result)
  if (typeof result !== 'object' || result === null || !('component' in result)) return result
  return isDefinition(result.component) ? { ...result, component: wireComponent(result.component) } : result
}

/** One component call as one unit: a refusal answered by `componentRefusal` (a 400, a 402, a
 *  403) leaves nothing of the call behind. `run` may await (a write through the canvas write
 *  entry, server/canvasWrites.ts): then this is a promise to await inside `writeRoute`, and
 *  anything but a refusal rejects to the error handlers. A synchronous `run` is answered here and
 *  then, and anything but a refusal is thrown, as it always was. */
function componentRoute(res: express.Response, run: () => Promise<unknown>): Promise<void>
function componentRoute(res: express.Response, run: () => unknown): void
function componentRoute(res: express.Response, run: () => unknown): Promise<void> | void {
  const refused = (error: unknown) => {
    if (!componentRefusal(res, error)) throw error
  }
  try {
    const done = transaction(run)
    if (!(done instanceof Promise)) {
      res.json(withoutRevisions(done))
      return
    }
    return done.then((value) => void res.json(withoutRevisions(value)), refused)
  } catch (error) {
    refused(error)
  }
}

type ComponentParams = { id: string; componentId: string }

/** A component call's refusal as its answer; false when the error is not one. */
function componentRefusal(res: express.Response, error: unknown): boolean {
  /* the 402 every client turns into the upgrade prompt: for the workspace
     that needs a plan, or for making one when the canvas is personal */
  if (error instanceof LibraryPlanError) {
    res.status(402).json({
      error: error.workspaceId ? 'workspace_plan_required' : 'library_needs_workspace',
      ...(error.workspaceId ? { workspaceId: error.workspaceId } : {}),
      message: error.message,
    })
    return true
  }
  if (error instanceof LibraryPublisherError) {
    res.status(403).json({ error: error.message, code: 'library_publish_restricted' })
    return true
  }
  if (error instanceof ComponentError) {
    res.status(400).json({ error: error.message })
    return true
  }
  return false
}

/** A route whose handler awaits a canvas write (server/canvasWrites.ts). Express 4 hands a
 *  synchronous handler's throw to the error handlers but drops an async one's rejection, so
 *  the rejection is passed on here: `undoRequest` then undoes the request's writes before
 *  anything answers it, as it did when these handlers were synchronous. */
function writeRoute<Params extends Record<string, string> = { id: string }>(
  handler: (req: express.Request<Params>, res: express.Response) => Promise<unknown>,
): express.RequestHandler<Params> {
  return (req, res, next) => {
    handler(req, res).catch(next)
  }
}

/** The version a request said it edited (`expectedUpdatedAt`, which `requireFrame` has checked
 *  is a nonnegative integer), as the command's `ifUpdatedAt`: the host checks it again as it
 *  writes, which is the check that counts. */
function versionCheck(expectedUpdatedAt: unknown): { ifUpdatedAt?: number } {
  return typeof expectedUpdatedAt === 'number' ? { ifUpdatedAt: expectedUpdatedAt } : {}
}

/** A canvas write refused for what its caller asserted: the frame moved past the version the
 *  request edited (the same 409 and body `requireFrame` answers), or is on another canvas. */
const canvasWriteRefusal: express.ErrorRequestHandler = (error, _req, res, next) => {
  if (res.headersSent) return next(error)
  if (error instanceof FrameVersionConflict) return res.status(409).json({ error: FRAME_CHANGED, frame: error.frame })
  if (error instanceof CanvasMismatchError) return res.status(409).json({ error: error.message })
  next(error)
}

/** Undo what the request has changed so far (nothing once its response has started). */
function undoRequestWrites(res: express.Response) {
  ;(res.locals.writes as OpenTransaction | undefined)?.rollback()
}

/** A handler threw: what the request had changed is undone before anything answers it. */
const undoRequest: express.ErrorRequestHandler = (error, _req, res, next) => {
  undoRequestWrites(res)
  next(error)
}

/** An import route's failure, passed on by writeRoute: what the request wrote is undone, a spent
 *  work budget answers 422 as everywhere (passed on), anything else the JSON 400 the import routes
 *  always answered, a refused write included. */
const importRefusal =
  (fallback: string): express.ErrorRequestHandler =>
  (error, _req, res, next) => {
    if (res.headersSent || error instanceof WorkBudgetError) return next(error)
    undoRequestWrites(res)
    res.status(400).json({ error: error instanceof Error ? error.message : fallback })
  }

/** An access change Postgres did not store (server/accessReads.ts): nothing changed, and the
 *  person is told to try again. */
const accessNotSaved: express.ErrorRequestHandler = (error, _req, res, next) => {
  if (!(error instanceof AccessNotSaved) || res.headersSent) return next(error)
  res.status(503).json({ error: error.message, code: 'access_not_saved' })
}

/** A request the component engine refused for costing too much: nothing was written. */
const workBudgetRefusal: express.ErrorRequestHandler = (error, _req, res, next) => {
  if (!(error instanceof WorkBudgetError) || res.headersSent) return next(error)
  res.status(422).json({ error: error.message, code: 'work_budget_exceeded' })
}

app.get('/api/canvases/:id/components', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'view')
  if (!canvas) return
  /* each one's earlier revisions are listed with it */
  await store.loadRevisions(canvas.id)
  /* the components in use; the soft-deleted ride along in the canvas itself (canvas.components) */
  res.json(activeComponents(canvas.components).map((def) => componentDetail(canvas, def)))
})

/* what this canvas can take components from: its workspace's published libraries
   first (`library`, read from their snapshots), then every other canvas this
   person can read, newest edit first, as a linked copy. A canvas with no
   components is listed too (the panel shows it greyed), so the list reads like
   Home. Importing takes edit, and this walks every canvas the person can read,
   so a viewer gets no such scan */
app.get('/api/canvases/:id/component-libraries', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'edit')
  if (!canvas) return
  const shared = librariesForCanvas(canvas)
  const sharedIds = new Set(shared.map((library) => library.canvasId))
  const others = (await canvasesFor(req.user!.id))
    .filter((meta) => meta.id !== canvas.id && !sharedIds.has(meta.id))
    .sort((a, b) => b.updatedAt - a.updatedAt)
  res.json([
    ...shared.map((library) => ({
      id: library.canvasId,
      name: library.name,
      library: true,
      components: library.components.map((entry) => ({ ...libraryEntry(entry), instances: 0 })),
    })),
    ...others.flatMap((meta) => {
      const other = store.getCanvas(meta.id)
      if (!other) return []
      return [
        {
          id: other.id,
          name: other.name,
          updatedAt: meta.updatedAt,
          ...(meta.previewFrameId ? { previewFrameId: meta.previewFrameId } : {}),
          ...(meta.shared ? { shared: true } : {}),
          components: activeComponents(other.components).map((def) => ({ ...importableEntry(def), instances: 0 })),
        },
      ]
    }),
  ])
})

/* this canvas and the workspace library: whether it may have one (and what is
   in the way), what it has published, and which of its linked components have
   a newer published state waiting to be pulled */
app.get('/api/canvases/:id/library', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'view')
  if (!canvas) return
  const block = libraryBlock(canvas)
  /* as a library: the canvases still on an older publication, among those this person can
     open. A canvas that has published nothing has none behind it, and is not asked */
  const behind = (isLibrary(canvas.id) ? await libraryConsumers(canvas) : []).filter(
    (consumer) => consumer.update_waiting,
  )
  const visible = await canvasesAllowing(
    req.user!.id,
    behind.map((consumer) => consumer.canvas_id),
  )
  res.json({
    billing: billing.billingEnabled(),
    entitled: !block,
    ...(block ? { blocked: block.reason } : {}),
    ...(canvas.workspaceId ? { workspaceId: canvas.workspaceId } : {}),
    /* the workspace's publish setting, for this viewer; editing the canvas is a separate question */
    canPublish: mayPublishFrom(canvas, req.user?.id),
    ...libraryStatus(canvas),
    updates: activeComponents(canvas.components).flatMap((def) => {
      const origin = originOf(canvas, def)
      return origin && def.source && origin.rev > def.source.rev
        ? [{ id: def.id, name: def.name, instances: usageOf(canvas, def.id).instances }]
        : []
    }),
    behind: behind.flatMap((consumer) =>
      consumer.update_waiting && visible.has(consumer.canvas_id)
        ? [{ id: consumer.canvas_id, name: consumer.canvas_name, components: consumer.update_waiting }]
        : [],
    ),
  })
})

app.post('/api/canvases/:id/library/publish', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'edit')
  if (!canvas) return
  const body = validated(res, libraryPublishSchema, req.body ?? {})
  if (!body) return
  componentRoute(res, () => {
    const result = publishToLibrary(canvas.id, body.components, userActor(req), req.user!.id)
    captureFeature(req.user!.id, 'library_published', 'ui', {
      canvas_id: canvas.id,
      published: result.published.length,
      removed: result.removed.length,
    })
    return result
  })
})

/* update everywhere: pull this library's latest publication into every canvas of
   the workspace using it. Its own request, never part of a publish; it changes only
   canvases this person may edit and answers with what it did, canvas by canvas */
app.post(
  '/api/canvases/:id/library/update-consumers',
  writeRoute(async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const userId = req.user!.id
    const canRead = async (id: string) => roleAllows(await canvasRole(userId, { id }), 'view')
    /* each canvas's edit right is read as the walk reaches it: access lost meanwhile counts */
    const canEdit = async (id: string) => {
      const other = store.getCanvas(id)
      return !!other && (await canEditCanvas(userId, other))
    }
    try {
      const report = await updateLibraryConsumers(canvas.id, userActor(req), {
        canEdit,
        canRead,
        publisherId: userId,
      })
      captureFeature(userId, 'library_updated_everywhere', 'ui', {
        canvas_id: canvas.id,
        canvases: report.canvases.length,
        skipped: report.skipped.length,
      })
      res.json(report)
    } catch (error) {
      /* the same answers as its neighbours: 402 for the plan, 400 for a refusal. Anything
         else goes on to `undoRequest`, which undoes what the request changed before the
         error handlers answer it (it failed before any canvas was updated) */
      if (!componentRefusal(res, error)) {
        console.error(`[library] could not update the canvases using ${canvas.id}:`, error)
        throw error
      }
    }
  }),
)

/* stop sharing: the named components, or the whole library */
app.delete('/api/canvases/:id/library', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'edit')
  if (!canvas) return
  const body = validated(res, libraryPublishSchema, req.body ?? {})
  if (!body) return
  componentRoute(res, () => unpublishFromLibrary(canvas.id, body.components, userActor(req), req.user!.id))
})

/* a workspace's libraries, for its own page: members only, like its fonts */
app.get('/api/workspaces/:id/libraries', async (req, res) => {
  if (!workspaces.isWorkspaceMember(req.params.id, req.user!.id))
    return res.status(404).json({ error: 'workspace not found' })
  /* a library serves the canvases of its workspace: those are the ones asked what they use.
     One that cannot be read just now is not counted */
  const inWorkspace = await workspaceCanvases(req.params.id)
  /* the ones this person can open: a library in a private folder is listed to the people inside */
  const libraries = librariesOfWorkspace(req.params.id)
  const held = await canvasesHeld(
    req.user!.id,
    libraries.map((library) => library.canvasId),
    'view',
  )
  res.json(
    libraries.flatMap((library) => {
      const source = store.getCanvas(library.canvasId)
      if (!source || !held.has(library.canvasId)) return []
      return [
        {
          id: library.canvasId,
          name: library.name,
          components: library.components.length,
          publishedAt: Math.max(...library.components.map((entry) => entry.publishedAt)),
          usedBy: inWorkspace.filter((other) =>
            (other.components ?? []).some((def) => def.source?.library && def.source.canvasId === library.canvasId),
          ).length,
          /* how many of them are on an older publication: what "Update everywhere" would reach */
          behind: consumersAmong(source, inWorkspace).filter((consumer) => consumer.update_waiting).length,
        },
      ]
    }),
  )
})

app.post(
  '/api/canvases/:id/components',
  writeRoute(async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const { actor } = componentContext(req, canvas)
    const body = validated(res, componentCreateSchema, req.body)
    if (!body) return
    await componentRoute(res, async () => {
      if (typeof body.html === 'string') {
        const created = await runCanvasWrite(canvas.id, {
          type: 'create-component',
          from: { kind: 'html', ...body, html: body.html, props: body.props as never, name: String(body.name ?? '') },
          actor,
        })
        return { component: created.component, converted: [] }
      }
      const { changed, ...created } = await runCanvasWrite(canvas.id, {
        type: 'create-component',
        from: {
          kind: 'element',
          name: String(body.name ?? ''),
          description: body.description,
          props: body.props as never,
          code: body.code,
          frameId: String(body.frameId ?? ''),
          element: String(body.element ?? ''),
          autoProps: body.autoProps,
        },
        actor,
      })
      /* what the editor needs to undo this as one step, as the write left it */
      return { ...created, frames: changed }
    })
  }),
)

app.post(
  '/api/canvases/:id/components/import',
  writeRoute(async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const source = String(req.body?.sourceCanvasId ?? '')
    const origin = store.getCanvas(source)
    /* a workspace library goes by the canvas, like its fonts: whoever may edit here may use it */
    const shared = librariesForCanvas(canvas).some((library) => library.canvasId === source)
    if (!shared && (!origin || !roleAllows(await canvasRole(req.user!.id, origin), 'view')))
      return res.status(403).json({ error: 'this account cannot read that canvas' })
    await componentRoute(res, async () => {
      const { component: def } = await runCanvasWrite(canvas.id, {
        type: 'import-component',
        from: source,
        component: String(req.body?.component ?? ''),
        actor: userActor(req),
      })
      if (def.source?.library) captureFeature(req.user!.id, 'library_component_used', 'ui', { canvas_id: canvas.id })
      return def
    })
  }),
)

app.patch(
  '/api/canvases/:id/components/:componentId',
  writeRoute<ComponentParams>(async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const body = validated(res, componentPatchSchema, req.body)
    if (!body) return
    await componentRoute(res, () =>
      runCanvasWrite(canvas.id, {
        type: 'update-component',
        component: req.params.componentId,
        input: { ...body, props: body.props as never },
        actor: userActor(req),
      }),
    )
  }),
)

app.delete(
  '/api/canvases/:id/components/:componentId',
  writeRoute<ComponentParams>(async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    await componentRoute(res, () =>
      runCanvasWrite(canvas.id, { type: 'delete-component', component: req.params.componentId, actor: userActor(req) }),
    )
  }),
)

/* a deleted component back in use (the `/restore` beside it puts a component back to an earlier revision) */
app.post(
  '/api/canvases/:id/components/:componentId/undelete',
  writeRoute<ComponentParams>(async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    await componentRoute(res, () =>
      runCanvasWrite(canvas.id, {
        type: 'restore-component',
        component: req.params.componentId,
        actor: userActor(req),
      }),
    )
  }),
)

/* every instance of a component turned into plain markup, in the background queue */
app.post(
  '/api/canvases/:id/components/:componentId/detach-instances',
  writeRoute<ComponentParams>(async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    await componentRoute(res, async () => {
      const { queued, instances, frames } = await runCanvasWrite(canvas.id, {
        type: 'detach-instances',
        component: req.params.componentId,
        actor: userActor(req),
      })
      return { queued, instances, frames }
    })
  }),
)

app.post(
  '/api/canvases/:id/components/:componentId/restore',
  writeRoute<ComponentParams>(async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    await componentRoute(res, () =>
      runCanvasWrite(canvas.id, {
        type: 'restore-component-version',
        component: req.params.componentId,
        rev: Number(req.body?.rev),
        actor: userActor(req),
      }),
    )
  }),
)

/* the revisions a component can be put back to, oldest first: what `init` and the
   `component` messages leave out, read when something shows them */
app.get('/api/canvases/:id/components/:componentId/revisions', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'view')
  if (!canvas) return
  await store.loadRevisions(canvas.id)
  const def = canvas.components?.find((candidate) => candidate.id === req.params.componentId)
  if (!def) return res.status(404).json({ error: 'component not found' })
  res.json({ rev: def.rev, revisions: def.history })
})

app.post(
  '/api/canvases/:id/components/:componentId/sync',
  writeRoute<ComponentParams>(async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    /* the canvases its components came from that this person may read */
    const userId = req.user!.id
    const readable = await readableSources(canvas.id, async (id) =>
      roleAllows(await canvasRole(userId, { id }), 'view'),
    )
    await componentRoute(res, async () => {
      const result = await runCanvasWrite(canvas.id, {
        type: 'sync-component',
        component: req.params.componentId,
        readable,
        actor: userActor(req),
      })
      if (result.updated && result.component.source?.library)
        captureFeature(req.user!.id, 'library_update_pulled', 'ui', { canvas_id: canvas.id })
      return result
    })
  }),
)

app.get('/api/canvases/:id/components/:componentId/preview', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'view')
  if (!canvas) return
  /* ?library=<canvas>: a component the workspace library publishes, as published,
     for a canvas that does not use it yet */
  const libraryId = typeof req.query.library === 'string' ? req.query.library : ''
  if (libraryId) {
    const snapshot = librariesForCanvas(canvas)
      .find((library) => library.canvasId === libraryId)
      ?.components.find((entry) => entry.id === req.params.componentId)
    if (!snapshot) return res.status(404).json({ error: 'component not found' })
    return res.json(previewDocument(libraryId, snapshotAsDef(snapshot)))
  }
  const def = findComponent(canvas.id, req.params.componentId)
  if (!def) return res.status(404).json({ error: 'component not found' })
  res.json(previewDocument(canvas.id, def))
})

app.post(
  '/api/frames/:id/instances',
  writeRoute(async (req, res) => {
    const current = await requireFrame(req, res, req.params.id, 'edit')
    if (!current) return
    const body = req.body ?? {}
    await componentRoute(res, () =>
      runCanvasWrite(current.canvasId, {
        type: 'insert-instance',
        input: {
          frameId: current.id,
          component: String(body.component ?? ''),
          props: body.props,
          target: body.target,
          position: body.position,
        },
        actor: userActor(req),
      }),
    )
  }),
)

app.patch(
  '/api/frames/:id/instances',
  writeRoute(async (req, res) => {
    const current = await requireFrame(req, res, req.params.id, 'edit')
    if (!current) return
    const changes = Array.isArray(req.body?.changes) ? req.body.changes : []
    await componentRoute(res, () =>
      runCanvasWrite(current.canvasId, {
        type: 'change-instances',
        frameId: current.id,
        changes,
        actor: userActor(req),
      }),
    )
  }),
)

app.put(
  '/api/frames/:id/approval',
  writeRoute(async (req, res) => {
    const current = await requireFrame(req, res, req.params.id, 'edit', req.body?.expectedUpdatedAt)
    if (!current) return
    const canvas = store.getCanvas(current.canvasId)
    if (!canvas || !(await canApproveCanvas(req.user!.id, canvas)))
      return res.status(403).json({ error: 'not_approver', message: 'only approvers can approve frames here' })
    const { status, expectedUpdatedAt } = req.body ?? {}
    if (expectedUpdatedAt === undefined)
      return res.status(400).json({ error: 'expectedUpdatedAt is required to approve the reviewed version' })
    if (status !== 'ready_for_dev' && status !== 'draft')
      return res.status(400).json({ error: 'status must be ready_for_dev or draft' })
    if (status === 'ready_for_dev' && actions.isFrameStreaming(current.id))
      return res.status(409).json({ error: 'Wait for the design to finish before approving it.' })
    res.json(
      await runCanvasWrite(current.canvasId, {
        type: 'set-approval',
        frameId: current.id,
        ready: status === 'ready_for_dev',
        user: { id: req.user!.id, name: req.user!.name },
        ...versionCheck(expectedUpdatedAt),
      }),
    )
  }),
)

app.post(
  '/api/frames/:id/append',
  writeRoute(async (req, res) => {
    const current = await requireFrame(req, res, req.params.id, 'edit')
    if (!current) return
    const { html_chunk, start, done } = req.body ?? {}
    const actor = userActor(req)
    const appended = await runCanvasWrite(current.canvasId, {
      type: 'append-frame-html',
      frameId: req.params.id,
      chunk: String(html_chunk ?? ''),
      actor,
      start: !!start,
      done: !!done,
    })
    if (!appended.ok) return res.status(404).json({ error: 'frame not found' })
    res.json({ ok: true, htmlBytes: appended.frame.html.length })
  }),
)

app.delete(
  '/api/frames/:id',
  writeRoute(async (req, res) => {
    const current = await requireFrame(req, res, req.params.id, 'edit', req.body?.expectedUpdatedAt)
    if (!current) return
    const actor = userActor(req)
    const frame = await runCanvasWrite(current.canvasId, {
      type: 'delete-frame',
      frameId: req.params.id,
      actor,
      ...versionCheck(req.body?.expectedUpdatedAt),
    })
    if (!frame) return res.status(404).json({ error: 'frame not found' })
    res.json({ ok: true })
  }),
)

/* design history: the states a frame had before later edits replaced them,
   newest first and without HTML; one version in full; restore (same
   permission model as editing — anyone with access to the canvas) */
app.get('/api/frames/:id/versions', async (req, res) => {
  if (!(await requireFrame(req, res, req.params.id, 'view'))) return
  res.json(await persist.listFrameVersions(req.params.id))
})

app.get('/api/frames/:id/versions/:versionId', async (req, res) => {
  const frame = await requireFrame(req, res, req.params.id, 'view')
  if (!frame) return
  const version = await persist.getFrameVersion(req.params.id, req.params.versionId)
  if (!version) return res.status(404).json({ error: 'version not found' })
  /* an older version can hold instances made from an earlier revision of their component */
  await store.loadRevisions(frame.canvasId)
  /* a preview is shown as a document of its own: the canvas's styles as they are now
     (a version keeps the frame's source, not what the canvas supplied then) */
  /* stored as a frame's row is, its instances as references: rendered from the components
     as they are now, like the styles */
  const html = store.wakeHtml(frame.canvasId, version.html, frame.id)
  res.json({ ...version, html: composedHtml(frame.canvasId, html) })
})

app.post(
  '/api/frames/:id/versions/:versionId/restore',
  writeRoute<{ id: string; versionId: string }>(async (req, res) => {
    const current = await requireFrame(req, res, req.params.id, 'edit')
    if (!current) return
    const actor = userActor(req)
    const restored = await runCanvasWrite(current.canvasId, {
      type: 'restore-version',
      frameId: req.params.id,
      versionId: req.params.versionId,
      actor,
    })
    if (restored === null) return res.status(404).json({ error: 'version not found' })
    if (!restored) return res.status(404).json({ error: 'frame not found' })
    captureFeature(req.user!.id, 'frame_version_restored', 'ui', { canvas_id: restored.frame.canvasId })
    res.json(restored)
  }),
)

/* through writeRoute: an element comment stamps the element's id through the canvas write
   entry, and a rejection there undoes the request instead of leaving it unanswered */
app.post(
  '/api/frames/:id/comments',
  writeRoute(async (req, res) => {
    const frame = await requireFrame(req, res, req.params.id, 'comment')
    if (!frame) return
    const { selector, elementId, snippet, x, y, elementOrigin } = req.body ?? {}
    const text = String(req.body?.text ?? '').trim()
    const canvas = store.getCanvas(frame.canvasId)
    const mentions = canvas
      ? await resolveCommentMentions(canvas, text, { picked: req.body?.mentions })
      : { ids: [], roleText: text }
    if (await refuseAgentMention(req, res, frame.canvasId, mentions.roleText)) return
    /* a comment that @mentions a resident agent is a new command to the team,
     so it's metered like a card; plain comments and replies stay free */
    let gate: Awaited<ReturnType<typeof allowance.consumeResidentTask>> | undefined
    if (mentionedRole(mentions.roleText, actions.canvasRoster(frame.canvasId))) {
      gate = await allowance.consumeResidentTask(req.user!.id)
      if (!gate.ok) {
        return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
      }
    }
    /* the element's stamp can be refused: a comment that is not posted gives the task back */
    const userId = req.user!.id
    const comment = await refundUnlessDone(
      gate,
      (charged) => allowance.refundResidentTask(charged, userId),
      () =>
        actions.addElementComment(
          req.params.id,
          { selector, elementId, snippet, text, x, y, elementOrigin, mentions },
          req.user!.name,
          userId,
        ),
      userId,
    )
    if (!comment) return res.status(404).json({ error: 'frame not found or empty text' })
    res.json(comment)
  }),
)

/* the stable id of an element inside a frame — stamped as data-doop-id into
   the frame HTML if it has none yet — for a link that outlives edits around
   it. Anyone who may comment may stamp: the write is an annotation, not a
   design change, so it leaves sign-off alone. */
app.post(
  '/api/frames/:id/element-id',
  writeRoute(async (req, res) => {
    const frame = await requireFrame(req, res, req.params.id, 'comment')
    if (!frame) return
    const selector = typeof req.body?.selector === 'string' ? req.body.selector.trim() : ''
    if (!selector || selector.length > actions.MAX_ELEMENT_SELECTOR_CHARS) {
      return res.status(400).json({ error: 'selector required' })
    }
    const snippet = typeof req.body?.snippet === 'string' ? req.body.snippet.slice(0, 400) : undefined
    const stamped = await runCanvasWrite(frame.canvasId, {
      type: 'stamp-element-id',
      frameId: frame.id,
      selector,
      by: req.user!.name,
      ...(snippet ? { like: snippet } : {}),
    })
    if (!stamped) return res.status(409).json({ error: 'the element could not be found in the frame right now' })
    res.json({ elementId: stamped.id, frameUpdatedAt: stamped.frame.updatedAt })
  }),
)

/* a comment pinned to a point on the canvas (world coordinates on one of its
   pages) rather than to an element — metered exactly like an element comment */
app.post('/api/canvases/:id/comments', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'comment')
  if (!canvas) return
  const { pageId, x, y, text } = req.body ?? {}
  if (typeof pageId !== 'string' || !canvasPages(canvas).some((page) => page.id === pageId)) {
    return res.status(400).json({ error: 'page not found' })
  }
  if (!Number.isFinite(x) || !Number.isFinite(y)) return res.status(400).json({ error: 'x and y must be numbers' })
  const body = String(text ?? '').trim()
  if (!body) return res.status(400).json({ error: 'empty text' })
  const mentions = await resolveCommentMentions(canvas, body, { picked: req.body?.mentions })
  if (await refuseAgentMention(req, res, canvas.id, mentions.roleText)) return
  let gate: Awaited<ReturnType<typeof allowance.consumeResidentTask>> | undefined
  if (mentionedRole(mentions.roleText, actions.canvasRoster(canvas.id))) {
    gate = await allowance.consumeResidentTask(req.user!.id)
    if (!gate.ok) {
      return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
    }
  }
  const comment = await actions.addCanvasComment(
    canvas.id,
    { pageId, x: Number(x), y: Number(y), text: body, mentions },
    req.user!.name,
    req.user!.id,
  )
  if (!comment) {
    /* the page went away while the meter was being written: give the task
       back — a failed refund is logged, never turned into a 500 */
    if (gate) {
      await allowance.refundResidentTask(gate, req.user!.id).catch((err) => {
        console.error(`[comments] could not refund a resident task for ${req.user!.id}:`, err)
      })
    }
    return res.status(409).json({ error: 'page removed meanwhile' })
  }
  res.json(comment)
})

app.post('/api/comments/:id/replies', async (req, res) => {
  const found = await actions.comment(req.params.id)
  if (!found) return res.status(404).json({ error: 'comment not found' })
  if (!(await requireCanvas(req, res, found.canvasId, 'comment'))) return
  const text = String(req.body?.text ?? '').trim()
  const canvas = store.getCanvas(found.canvasId)
  if (!text || !canvas || !(await actions.openThread(req.params.id))) {
    return res.status(404).json({ error: 'thread resolved or empty text' })
  }
  const mentions = await resolveCommentMentions(canvas, text, {
    authorIds: threadAuthorIds(found),
    picked: req.body?.mentions,
  })
  if (await refuseAgentMention(req, res, found.canvasId, mentions.roleText)) return
  /* same rule as a fresh comment: only an @mention costs a resident task */
  let gate: Awaited<ReturnType<typeof allowance.consumeResidentTask>> | undefined
  if (mentionedRole(mentions.roleText, actions.canvasRoster(found.canvasId))) {
    gate = await allowance.consumeResidentTask(req.user!.id)
    if (!gate.ok) {
      return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
    }
  }
  const reply = await actions.replyToComment(req.params.id, text, req.user!.name, req.user!.id, 'user', mentions)
  if (!reply) {
    /* the thread closed while the meter was being written: give the task
       back — a failed refund is logged, never turned into a 500 */
    if (gate) {
      await allowance.refundResidentTask(gate, req.user!.id).catch((err) => {
        console.error(`[comments] could not refund a resident task for ${req.user!.id}:`, err)
      })
    }
    return res.status(409).json({ error: 'thread resolved meanwhile' })
  }
  res.json(reply)
})

app.post('/api/comments/:id/resolve', async (req, res) => {
  const found = await actions.comment(req.params.id)
  if (!found) return res.status(404).json({ error: 'comment not found' })
  if (!(await requireCanvas(req, res, found.canvasId, 'comment'))) return
  res.json(await actions.resolveComment(req.params.id, req.user!.name))
})

/* drag a thread's pin somewhere else: onto an element, a frame as a whole
   or the canvas. The whole thread moves, and anyone who may comment may move. Through
   writeRoute, as a new comment: a stamp's rejection undoes the request */
app.patch(
  '/api/comments/:id/anchor',
  writeRoute(async (req, res) => {
    const found = await actions.comment(req.params.id)
    if (!found) return res.status(404).json({ error: 'comment not found' })
    if (!(await requireCanvas(req, res, found.canvasId, 'comment'))) return
    const { frameId, selector, elementId, snippet, pageId, x, y, elementOrigin } = req.body ?? {}
    let anchor: CommentAnchorInput
    if (typeof frameId === 'string') {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return res.status(400).json({ error: 'x and y must be numbers' })
      anchor = {
        frameId,
        ...(typeof selector === 'string' ? { selector } : {}),
        ...(typeof elementId === 'string' ? { elementId } : {}),
        elementOrigin,
        snippet: String(snippet ?? ''),
        x: Number(x),
        y: Number(y),
      }
    } else if (typeof pageId === 'string') {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return res.status(400).json({ error: 'x and y must be numbers' })
      anchor = { pageId, x: Number(x), y: Number(y) }
    } else return res.status(400).json({ error: 'frameId or pageId required' })
    const moved = await actions.moveComment(req.params.id, anchor, req.user!.name)
    if (!moved) return res.status(404).json({ error: 'frame or page not found' })
    res.json(moved)
  }),
)

app.post('/api/comments/:id/retry', async (req, res) => {
  const found = await actions.comment(req.params.id)
  if (!found) return res.status(404).json({ error: 'comment not found' })
  if (!(await requireCanvas(req, res, found.canvasId, 'edit'))) return
  const gate = await allowance.consumeResidentTask(req.user!.id)
  if (!gate.ok) {
    return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
  }
  res.json(await actions.retryComment(req.params.id, req.user!.name))
})

/* Import one page immediately, or discover + import a user-reviewed set of
   same-site pages. Discovery and capture are separate requests on purpose:
   nothing gets added to the canvas until the user confirms the page list. */
const imports = rateLimiter({ limit: 5, windowMs: 60_000 })
function takeImportSlot(userId: string): boolean {
  return imports.take(userId)
}

app.post('/api/canvases/:id/import/discover', async (req, res) => {
  if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
  try {
    const { discoverSitePages, assertPublicHttpUrl } = await import('./importer.ts')
    const url = String(req.body?.url ?? '')
    assertPublicHttpUrl(url)
    if (!takeImportSlot(req.user!.id)) return res.status(429).json({ error: 'too many imports — wait a minute' })
    res.json(await discoverSitePages(url))
  } catch (e) {
    res.status(400).json({ error: e instanceof Error ? e.message : 'page discovery failed' })
  }
})

/* Extension-owned canvas routes (the Storybook import and future integrations):
   each extension mounts under /api/canvases/:id/<extension id> with the
   core's own canvas gate and import rate slot. */
for (const extension of extensions) {
  if (extension.canvasRouter) {
    app.use(
      `/api/canvases/:id/${extension.id}`,
      extension.canvasRouter({ requireCanvas, takeImportSlot, undoRequest: undoRequestWrites }),
    )
  }
}

/* Imports write through the canvas write entry. Whatever fails (a capture, a file that cannot
   be read, a refused write) goes to `importRefusal`, which undoes the request first */
app.post<{ id: string }>(
  '/api/canvases/:id/import',
  writeRoute(async (req, res) => {
    const canvas = await requireCanvas(req, res, req.params.id, 'edit')
    if (!canvas) return
    const { importSitePages, assertPublicHttpUrl, isSameSiteUrl, MAX_SITE_PAGES } = await import('./importer.ts')
    const requested: string[] | null = Array.isArray(req.body?.urls)
      ? (req.body.urls as unknown[]).map((value) => String(value))
      : null

    if (requested) {
      if (!requested.length) return res.status(400).json({ error: 'select at least one page' })
      if (requested.length > MAX_SITE_PAGES) {
        return res.status(400).json({ error: `a website import is limited to ${MAX_SITE_PAGES} pages` })
      }
      /* Validate the whole batch before consuming a slot or opening Chromium. */
      const validated = requested.map((url) => assertPublicHttpUrl(url))
      const [first, ...rest] = validated
      if (first && rest.some((url) => !isSameSiteUrl(url, first))) {
        return res.status(400).json({ error: 'all selected pages must belong to the same website' })
      }
      const urls = [...new Set(validated.map((url) => url.href))]
      if (!takeImportSlot(req.user!.id)) return res.status(429).json({ error: 'too many imports — wait a minute' })

      const captures = await importSitePages(urls)
      const actor = userActor(req)
      const frames = []
      const failures: { url: string; error: string }[] = []
      const rightmost = canvas.frames.reduce((right, frame) => Math.max(right, frame.x + frame.width), 0)
      const startX = canvas.frames.length ? rightmost + 80 : 120
      const columns = 3
      let column = 0
      let y = 120
      let rowHeight = 0

      for (const capture of captures) {
        if (!capture.page) {
          failures.push({ url: capture.url, error: capture.error ?? 'import failed' })
          continue
        }
        const imported = capture.page
        /* page by page: one refused is reported like a page that could not be captured, and
           the pages already landed stay */
        const landed = await landImportFrame('website import', canvas.id, {
          type: 'create-frame',
          input: {
            name: imported.title.slice(0, 80),
            x: startX + column * (imported.width + 80),
            y,
            width: imported.width,
            height: imported.height,
            html: imported.html,
          },
          actor,
        })
        if (!landed.ok || !landed.result) {
          failures.push({ url: capture.url, error: landed.ok ? 'canvas not found' : landed.error.message })
          continue
        }
        frames.push(landed.result)
        rowHeight = Math.max(rowHeight, imported.height)
        column++
        if (column === columns) {
          column = 0
          y += rowHeight + 80
          rowHeight = 0
        }
      }
      return res.json({ frames, failures })
    }

    const url = String(req.body?.url ?? '')
    /* Validate before consuming a rate-limit slot — typos shouldn't burn quota. */
    assertPublicHttpUrl(url)
    if (!takeImportSlot(req.user!.id)) return res.status(429).json({ error: 'too many imports — wait a minute' })
    const { frame } = await createImportedWebpageFrame({ canvasId: canvas.id, url, actor: userActor(req) })
    if (!frame) return res.status(404).json({ error: 'canvas not found' })
    res.json(frame)
  }),
  importRefusal('import failed'),
)

app.post('/api/canvases/:id/cards', async (req, res) => {
  if (!(await requireCanvas(req, res, req.params.id, 'edit'))) return
  const title = String(req.body?.title ?? '').trim()
  if (!title) return res.status(400).json({ error: 'empty title' })
  if (exceedsCardTargetLimit(req.body?.scope)) {
    return res.status(400).json({ error: `Select up to ${MAX_CARD_TARGETS} targets per prompt` })
  }
  const gate = await allowance.consumeResidentTask(req.user!.id)
  if (!gate.ok) {
    return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
  }
  const card = await actions.addQueuedCard(
    req.params.id,
    title,
    req.user!.name,
    req.body?.agents,
    req.body?.attachments,
    req.user!.id,
    req.body?.scope,
    req.body?.runner,
  )
  if (!card) {
    await allowance.refundResidentTask(gate, req.user!.id)
    return res.status(404).json({ error: 'Canvas or selected targets no longer available' })
  }
  res.json(card)
})

app.post('/api/canvases/:canvasId/cards/:id/done', async (req, res) => {
  if (!(await requireCanvas(req, res, req.params.canvasId, 'edit'))) return
  const card = await actions.completeCard(req.params.canvasId, req.params.id)
  if (!card) return res.status(404).json({ error: 'card not found' })
  res.json(card)
})

app.post('/api/canvases/:canvasId/cards/:id/retry', async (req, res) => {
  if (!(await requireCanvas(req, res, req.params.canvasId, 'edit'))) return
  const gate = await allowance.consumeResidentTask(req.user!.id)
  if (!gate.ok) {
    return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
  }
  const card = await actions.retryCard(req.params.canvasId, req.params.id, req.user!.name)
  if (!card) return res.status(404).json({ error: 'card not found' })
  res.json(card)
})

app.post('/api/canvases/:canvasId/cards/:id/stop', async (req, res) => {
  if (!(await requireCanvas(req, res, req.params.canvasId, 'edit'))) return
  const card = await actions.stopCard(req.params.canvasId, req.params.id, req.user!.name)
  if (!card) return res.status(404).json({ error: 'card not found' })
  res.json(card)
})

app.post('/api/tasks/:id/feedback', async (req, res) => {
  const canvasId = await persist.taskCanvasId(req.params.id)
  if (!canvasId) return res.status(404).json({ error: 'task not found' })
  if (!(await requireCanvas(req, res, canvasId, 'edit'))) return
  /* only a task the canvas still shows takes a reply: checked before the reply is charged */
  if (!(await actions.task(canvasId, req.params.id))) return res.status(404).json({ error: 'task not found' })
  const text = String(req.body?.text ?? '').trim()
  if (!text) return res.status(400).json({ error: 'empty text' })
  const gate = await allowance.consumeResidentTask(req.user!.id)
  if (!gate.ok) {
    return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
  }
  const fb = await actions.addTaskFeedback(canvasId, req.params.id, req.user!.name, text, req.user!.id)
  if (!fb) return res.status(404).json({ error: 'task not found or empty text' })
  res.json(fb)
})

app.post('/api/feedback/:id/retry', async (req, res) => {
  const canvasId = await persist.feedbackCanvasId(req.params.id)
  if (!canvasId) return res.status(404).json({ error: 'feedback not found' })
  if (!(await requireCanvas(req, res, canvasId, 'edit'))) return
  if (!(await actions.feedback(canvasId)).some((feedback) => feedback.id === req.params.id))
    return res.status(404).json({ error: 'feedback not found' })
  const gate = await allowance.consumeResidentTask(req.user!.id)
  if (!gate.ok) {
    return res.status(403).json({ error: 'resident_limit', used: gate.used, limit: gate.limit })
  }
  res.json(await actions.retryTaskFeedback(canvasId, req.params.id, req.user!.name))
})

app.get('/api/frames/:id/screenshot.png', async (req, res) => {
  const frame = await requireFrame(req, res, req.params.id, 'view')
  if (!frame) return
  try {
    const { renderFrame } = await import('./screenshot.ts')
    const scale = fitExportScale(frame, parseExportScale(req.query.scale) ?? 1)
    const png = await renderFrame(frame, fullFrameRenderScale(frame, scale))
    res.type('png').send(png)
  } catch (e) {
    sendRenderFailure(res, e)
  }
})

/* Vector PDF of frames on a canvas, a page per frame: ?frames=<id>,<id>
   picks frames, pages in the order listed, else ?page=<pageId> (default the
   first page) takes every visible frame there, in reading order. A GET so a read-only
   impersonation session can export too. */
app.get('/api/canvases/:id/export.pdf', async (req, res) => {
  const canvas = await requireCanvas(req, res, req.params.id, 'view')
  if (!canvas) return
  const pdf = await import('./pdfExport.ts')
  const frameIds = typeof req.query.frames === 'string' ? req.query.frames.split(',').filter(Boolean) : undefined
  const pageId = typeof req.query.page === 'string' && req.query.page ? req.query.page : undefined
  const selection = pdf.selectPdfFrames(canvas, { frameIds, pageId })
  if (!selection.ok) return res.status(selection.status).json({ error: selection.error })
  if (!pdf.pdfRendererAvailable()) {
    return res.status(503).json({ error: pdf.PDF_UNAVAILABLE_MESSAGE })
  }
  if (!pdf.takePdfExportSlot(req.user!.id)) {
    res.set('Retry-After', '60')
    return res.status(429).json({ error: 'PDF export rate limit — wait a minute' })
  }
  try {
    const buf = await pdf.renderFramesPdf(selection.frames)
    res.set('Content-Type', 'application/pdf')
    res.set('Content-Disposition', `attachment; filename="${pdf.pdfFileName(canvas, selection.frames)}"`)
    res.set('Cache-Control', 'no-store')
    return res.send(buf)
  } catch (e) {
    if (e instanceof pdf.PdfRendererUnavailableError) return res.status(503).json({ error: e.message })
    return sendRenderFailure(res, e, 'PDF export failed')
  }
})

/* MCP endpoint — point any MCP-capable AI at http://localhost:PORT/mcp.
   Protected by OAuth: unauthenticated calls get 401 + discovery pointers. */
app.all('/mcp', handleMcpRequest)

/* OAuth discovery metadata at the root, where MCP clients look for it
   (better-auth serves these under /api/auth; we bridge the web-standard
   handlers into Express). The provider names its end-session endpoint, which Doop keeps
   closed (UNUSED_AUTH_PATHS): a document must not send a client to an address that answers
   404, so it is left out. */
function discoveryDocument(handler: (req: globalThis.Request) => Promise<globalThis.Response>) {
  return async (req: express.Request, res: express.Response) => {
    const out = await handler(new globalThis.Request(`${req.protocol}://${req.get('host')}${req.originalUrl}`))
    const { end_session_endpoint: _closed, ...document } = (await out.json()) as Record<string, unknown>
    res.status(out.status)
    out.headers.forEach((v, k) => k.toLowerCase() !== 'content-length' && res.setHeader(k, v))
    res.send(JSON.stringify(document))
  }
}
app.get('/.well-known/oauth-authorization-server', (req, res) =>
  discoveryDocument(oauthProviderAuthServerMetadata(auth))(req, res),
)
/* The same document under the OpenID Connect name: ChatGPT accepts either,
   but its Enterprise workspace-domain restriction reads only this one (it
   needs the userinfo_endpoint better-auth already lists there). */
app.get('/.well-known/openid-configuration', (req, res) =>
  discoveryDocument(oauthProviderOpenIdConfigMetadata(auth))(req, res),
)

/* Protected-resource metadata must name the exact endpoint the CLIENT
   connected to (RFC 9728 §3.3 — strict clients such as Muse reject a `resource`
   that differs from the URL they called, so it is `<origin>/mcp`, never the bare
   origin), while the authorization server stays on the canonical origin. In dev
   the app may be reached via :4300, :4301 (vite port bump) or :4400 — all must
   validate, so the origin is echoed from the request. Both well-known paths
   serve the same document, the shape Linear ships. */
function protectedResourceMetadata(req: express.Request, res: express.Response) {
  res.json({
    resource: `${req.protocol}://${req.get('host')}/mcp`,
    authorization_servers: [env.BETTER_AUTH_URL],
    jwks_uri: `${env.BETTER_AUTH_URL}/api/auth/jwks`,
    scopes_supported: MCP_SCOPES,
    bearer_methods_supported: ['header'],
    resource_signing_alg_values_supported: ['RS256'],
  })
}
app.get('/.well-known/oauth-protected-resource', protectedResourceMetadata)
/* path-aware variant some clients probe for a resource at /mcp */
app.get('/.well-known/oauth-protected-resource/mcp', protectedResourceMetadata)

/* robots + minimal sitemap for every deployment */
app.get('/robots.txt', (_req, res) => {
  res
    .type('text/plain')
    .send(`User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /c/\n\nSitemap: ${env.BETTER_AUTH_URL}/sitemap.xml\n`)
})
app.get('/sitemap.xml', (_req, res) => {
  res
    .type('application/xml')
    .send(
      `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url><loc>${env.BETTER_AUTH_URL}/</loc></url>\n</urlset>\n`,
    )
})

/* production: serve the built client */
if (env.isProduction) {
  const dist = path.join(process.cwd(), 'dist')
  app.use(express.static(dist))
  /* a missing bundle or source map is a 404, not the app shell: HTML served
     as a .js or .map breaks module loads and source map resolution */
  app.get('/assets/{*splat}', (_req, res) => res.sendStatus(404))
  /* Safari reads Smart App Banners from the initial document, before React
     mounts. The native app checks the canvas link against its signed-in server. */
  let canvasIndex: string | undefined
  app.get('/c/:canvasId', (req, res) => {
    canvasIndex ??= readFileSync(path.join(dist, 'index.html'), 'utf8')
    const content = canvasAppBanner(req.params.canvasId, new URL(env.BETTER_AUTH_URL).origin)
    res.type('html').send(canvasIndex.replace('</head>', `<meta name="apple-itunes-app" content="${content}"></head>`))
  })
  /* `root`: Express 5 refuses a file under a dot folder, and only the part below the root is checked */
  app.get('/{*splat}', (_req, res) => res.sendFile('index.html', { root: dist }))
}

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

/* A signed-out visitor on a link-shared canvas watches it as a guest
   (guestCanvasRole): view only, silent like a view-as session (no presence,
   no cursor, nothing it sends is relayed) and without the team's
   conversation (GUEST_HIDDEN). Anything else — a private canvas, a missing
   one — is the same 4401, so the sign-in screen does not reveal which. */
/** Load a canvas for a join and answer the page it opens on; undefined (and the
 *  socket closed) when it cannot be read. The browser retries on any close it
 *  does not know, so a canvas whose storage is briefly away opens once it
 *  answers, instead of the socket staying open with no `init` and the person
 *  looking at an empty canvas. */
async function loadForJoin(
  ws: WebSocket,
  canvas: Canvas,
  msg: { pageId?: unknown; frameId?: unknown },
  onDemand: boolean,
  /** a member's join: the canvas's comments are shown as it opens, read beside its page */
  withComments: boolean,
): Promise<{ pageId: string; comments: ElementComment[] } | undefined> {
  try {
    /* what is kept with an open canvas (its agent tasks) is sent in `init` */
    await store.loadContent(canvas.id)
    const pageId = joinPage(canvas, msg)
    const [, comments] = await Promise.all([
      onDemand ? store.loadPages(canvas.id, [pageId]) : store.load(canvas.id),
      withComments ? actions.comments(canvas.id) : [],
    ])
    return { pageId, comments }
  } catch (error) {
    console.error('[room] could not load canvas for a join', canvas.id, error)
    if (ws.readyState === WebSocket.OPEN) ws.close(1011, 'canvas could not be loaded')
    return undefined
  }
}

async function joinAsGuest(
  ws: WebSocket,
  canvasId: string,
  clientId: string,
  canvas: Canvas | undefined,
  pageId: string | undefined,
  onDemand: boolean,
  composes: boolean,
) {
  const changes = joinMark(canvasId)
  const role = canvas && (await guestCanvasRole(canvas))
  if (!canvas || !role || !pageId || ws.readyState !== WebSocket.OPEN) {
    ws.close(4401, 'unauthorized')
    return
  }
  /* an access change committed while this read was on its way: it joins again, and reads again */
  if (joinMark(canvasId) !== changes) {
    ws.close(1011, 'access changed while joining')
    return
  }
  const presence: Presence = { clientId, name: '', color: colorFor(clientId), kind: 'user', activeFrameId: null }
  const sent: SentFrames = new Map()
  if (!composes) rememberTokens(canvas)
  const opened = canvasForInit(canvas, onDemand ? pageId : 'all', { composes, sent, canvasId: canvas.id })
  conns.set(ws, {
    ws,
    canvasId,
    role,
    approver: false,
    presence,
    silent: true,
    pages: new Set(opened.loadedPageIds),
    joinedPages: new Set(canvasPages(canvas).map((page) => page.id)),
    shown: new Set([pageId]),
    onDemand,
    composes,
    sent,
  })
  const {
    guidelines: _guidelines,
    references: _references,
    memberIds: _memberIds,
    memberRoles: _memberRoles,
    ...shown
  } = opened.canvas
  send(ws, {
    type: 'init',
    canvas: { ...shown, role, landingPageId: landingPageOf(canvas), team: teamOfCanvas(canvas) },
    loadedPageIds: opened.loadedPageIds,
    presences: [
      ...room(canvasId)
        .filter((c) => c.ws !== ws && !c.silent)
        .map((c) => guestPresence(c.presence)),
      ...[...(agentPresences.get(canvasId)?.values() ?? [])].map(guestPresence),
    ],
    activity: [],
    tasks: [],
    feedback: [],
    comments: [],
    decisions: [],
    proposals: [],
    selfColor: presence.color,
    serverBuild: BUILD_ID,
  })
}

/** sockets already logged for a malformed message: one line per visit, however many follow.
 *  Node prints `console.debug` like `console.log`, and a client with a bad cursor sends one
 *  every frame. Keyed by the socket itself because a malformed `join` arrives before it has a
 *  `conns` entry; weak, so a closed socket leaves nothing behind to clean up. */
const loggedMalformed = new WeakSet<WebSocket>()

/** A room message as `clientMessageSchema` (shared/roomSchemas.ts) takes it, or `undefined`
 *  for one that is not JSON or does not match: dropped, never acted on or relayed to peers. */
function clientMessage(ws: WebSocket, raw: WebSocket.RawData): ClientMessage | undefined {
  let data: unknown
  try {
    data = JSON.parse(String(raw))
  } catch {
    return undefined
  }
  const parsed = clientMessageSchema.safeParse(data)
  if (parsed.success) return parsed.data
  if (!loggedMalformed.has(ws)) {
    loggedMalformed.add(ws)
    const issue = parsed.error.issues[0]
    const type: unknown = (data as { type?: unknown } | null)?.type
    const what = typeof type === 'string' ? type.slice(0, 40) : 'untyped'
    console.debug(`[room] dropped a malformed ${what} message: ${issue?.path.join('.')} ${issue?.message}`)
  }
  return undefined
}

/** What the slow-operation ledger and a stall line call a join. It is named only, not run
 *  inside the operation (`withinOperation`): a join's parsing stays unscoped work, which is
 *  logged when it goes over its budget, where a refusal would throw with nothing to catch it. */
function joinLabel(msg: Extract<ClientMessage, { type: 'join' }>): string {
  if (msg.pagesOnDemand === true) return 'room join'
  const frames = store.getCanvas(msg.canvasId)?.frames.length ?? 0
  return `room join, whole canvas of ${frames} frame(s)`
}

wss.on('connection', (ws, upgradeReq) => {
  /* the session cookie rides the upgrade request; resolve it once */
  const sessionPromise = auth.api.getSession({ headers: fromNodeHeaders(upgradeReq.headers) }).catch(() => null)

  ws.on('message', async (raw) => {
    /* a socket on its way out (its access gone) is not listened to */
    if (ws.readyState !== WebSocket.OPEN) return
    const msg = clientMessage(ws, raw)
    if (!msg) return
    const joining = msg.type === 'join' ? beginOperation(joinLabel(msg), msg.canvasId) : undefined
    try {
      await onRoomMessage(msg)
    } finally {
      if (joining) endOperation(joining)
    }
  })

  const onRoomMessage = async (msg: ClientMessage) => {
    const conn = conns.get(ws)

    if (msg.type === 'join') {
      /* one join per socket (the browser opens a new socket for another canvas): a second one
         would carry what the first room held into the next */
      if (conns.has(ws) || joining.has(ws)) {
        ws.close(1008, 'one join per connection')
        return
      }
      joining.add(ws)
      try {
        const session = await sessionPromise
        let canvas = store.getCanvas(msg.canvasId)
        const onDemand = msg.pagesOnDemand === true
        const composes = msg.composesFrames === true
        if (!session) {
          /* only a canvas the guest may open is loaded for them, and only the page it opens on */
          let pageId: string | undefined
          if (canvas && (await guestCanvasRole(canvas))) {
            pageId = (await loadForJoin(ws, canvas, msg, onDemand, false))?.pageId
            if (pageId === undefined) return
            canvas = store.getCanvas(msg.canvasId)
          }
          if (ws.readyState !== WebSocket.OPEN) return
          await joinAsGuest(ws, msg.canvasId, msg.clientId, canvas, pageId, onDemand, composes)
          return
        }
        if (!canvas) {
          /* a typo'd id or a canvas someone just deleted: say so and close,
             instead of leaving the socket open with nothing ever coming back.
             The client used to sit on a blank, unusable canvas UI forever
             waiting for an 'init' that would never arrive. */
          ws.close(4404, 'not found')
          return
        }
        /* checked before loading, so a denied join never loads the canvas */
        if (!(await canvasRole(session.user.id, canvas))) {
          ws.close(4403, 'no access')
          return
        }
        /* only the page the browser opens on is read; it asks for others as it opens them */
        const joined = await loadForJoin(ws, canvas, msg, onDemand, true)
        if (!joined) return
        /* the canvas's comments as they are in memory: the list stays current until it is sent */
        const { pageId, comments } = joined
        /* a socket that closed while it waited must not join: its close
           already ran, so it would sit in the room and pin the canvas */
        if (ws.readyState !== WebSocket.OPEN) return
        canvas = store.getCanvas(msg.canvasId)
        if (!canvas) {
          ws.close(4404, 'not found')
          return
        }
        /* and again after: access removed while the canvas loaded must not
           still receive its designs and conversation */
        const changes = joinMark(msg.canvasId)
        const { role, approver } = await canvasAccessFor(session.user.id, canvas)
        if (ws.readyState !== WebSocket.OPEN) return
        /* an access change committed while this read was on its way, and its re-check may have
           missed this socket: it joins again, and reads again */
        if (joinMark(msg.canvasId) !== changes) {
          ws.close(1011, 'access changed while joining')
          return
        }
        canvas = store.getCanvas(msg.canvasId)
        if (!canvas) {
          ws.close(4404, 'not found')
          return
        }
        if (!role) {
          ws.close(4403, 'no access')
          return
        }
        const presence: Presence = {
          clientId: msg.clientId,
          userId: session.user.id,
          name: session.user.name, // session identity, not whatever the client claims
          image: avatarUrl(session.user.image),
          color: colorFor(msg.clientId),
          kind: 'user',
          activeFrameId: null,
        }
        const silent = !!(session.session as { impersonatedBy?: string | null }).impersonatedBy
        const sent: SentFrames = new Map()
        if (!composes) rememberTokens(canvas)
        const opened = canvasForInit(canvas, onDemand ? pageId : 'all', { composes, sent, canvasId: canvas.id })
        conns.set(ws, {
          ws,
          canvasId: msg.canvasId,
          userId: session.user.id,
          role,
          approver: approver && !silent,
          presence,
          silent,
          pages: new Set(opened.loadedPageIds),
          joinedPages: new Set(canvasPages(canvas).map((page) => page.id)),
          shown: new Set([pageId]),
          onDemand,
          composes,
          sent,
        })
        const others = room(msg.canvasId)
          .filter((c) => c.ws !== ws && !c.silent)
          .map((c) => c.presence)
        const agents = [...(agentPresences.get(msg.canvasId)?.values() ?? [])]
        send(ws, {
          type: 'init',
          canvas: {
            ...opened.canvas,
            role,
            approver: approver && !silent,
            landingPageId: landingPageOf(canvas),
            team: teamOfCanvas(canvas),
          },
          loadedPageIds: opened.loadedPageIds,
          presences: [...others, ...agents],
          /* read when the Activity tab opens (GET /api/canvases/:id/activity); empty for a browser
             from before that, which shows the lines from here on */
          activity: [],
          tasks: await actions.tasks(msg.canvasId),
          feedback: await actions.feedback(msg.canvasId),
          comments,
          decisions: actions.getDecisions(msg.canvasId),
          proposals: actions.getProposals(msg.canvasId),
          selfColor: presence.color,
          serverBuild: BUILD_ID,
        })
        /* An admin looking at a canvas must not act on it. Announcing presence
           would impersonate the owner in the room; maybePlay would have the
           demo agent perform on an untouched signup canvas; the card kick would
           start the resident agent working. All three are things the owner's
           own visit is supposed to trigger, not a support session. */
        if (silent) return
        broadcast(msg.canvasId, { type: 'presence:join', presence }, presence.clientId)
        /* the demo and the card kick are the owner's team at work — a share
           link visitor without edit rights is only looking */
        if (role !== 'edit') return
        demo.maybePlay(msg.canvasId) // first visit to a fresh signup canvas: the demo agent performs
        /* Start never-attempted cards. Failed/interrupted cards are excluded. */
        if (
          (await actions.tasks(msg.canvasId)).some(
            (t) => t.queuedBy && !t.agentName && !t.endedAt && !actions.isOutsideCard(t),
          )
        ) {
          import('./resident.ts').then((r) => r.onFeedback(msg.canvasId)).catch(() => {})
        }
        return
      } catch (error) {
        joining.delete(ws)
        /* its access could not be read: it tries again, as after any dropped connection */
        console.error('[room] join failed', error)
        ws.close(1011, 'join failed')
      }
      return
    }

    if (!conn) return
    /* every visitor reads the pages it opens, view-as and guests included */
    if (msg.type === 'page:load') {
      if (connRole(conn)) void sendPage(conn, msg.pageId)
      return
    }
    if (msg.type === 'pages:shown') {
      conn.shown = shownPages(conn.canvasId, msg.pageIds)
      return
    }
    if (conn.silent) return // view-as connections receive updates but never emit
    /* its access is being decided again: what it sends waits for nothing, it is dropped */
    if (held.has(ws)) return
    const { canvasId, presence } = conn
    /* view and comment visitors share cursors and viewports; claiming a
       frame for editing or broadcasting a frame drag is editor-only */
    const role = connRole(conn)
    if (!role) {
      ws.close(4403, 'no access')
      return
    }
    if (!roleAllows(role, roomMessageNeeds(msg))) return

    switch (msg.type) {
      case 'cursor':
        presence.cursor = { x: msg.x, y: msg.y }
        broadcast(canvasId, { type: 'cursor', clientId: presence.clientId, x: msg.x, y: msg.y }, presence.clientId)
        break
      case 'viewport':
        presence.viewport = msg.viewport
        broadcast(
          canvasId,
          { type: 'viewport', clientId: presence.clientId, viewport: msg.viewport },
          presence.clientId,
        )
        break
      case 'editing':
        presence.activeFrameId = msg.frameId
        broadcast(canvasId, { type: 'editing', clientId: presence.clientId, frameId: msg.frameId }, presence.clientId)
        break
      case 'frame:drag':
        broadcast(
          canvasId,
          {
            type: 'frame:drag',
            clientId: presence.clientId,
            frameId: msg.frameId,
            x: msg.x,
            y: msg.y,
            width: msg.width,
            height: msg.height,
            ...(msg.rotation !== undefined ? { rotation: msg.rotation } : {}),
          },
          presence.clientId,
        )
        break
    }
  }

  ws.on('close', () => {
    held.delete(ws)
    heldChars.delete(ws)
    const conn = conns.get(ws)
    if (!conn) return
    conns.delete(ws)
    if (!conn.composes && !room(conn.canvasId).some((c) => !c.composes)) forgetTokens(conn.canvasId)
    if (conn.silent) return // never announced a join, so nothing to leave
    broadcast(conn.canvasId, { type: 'presence:leave', clientId: conn.presence.clientId })
  })
})

server.listen({ port: PORT, host: HOST }, () => {
  const displayHost = HOST?.includes(':') ? `[${HOST}]` : (HOST ?? 'localhost')
  console.log(`⟡ doop server     http://${displayHost}:${PORT}`)
  /* frame HTML is loaded per canvas; a canvas nobody has used for
     CANVAS_IDLE_MS gives it back, unless a room, agent or stream is on it.
     Started here, once the room state it asks about exists. */
  store.setInUse((canvasId) => {
    /* an agent or a stream may touch any page; people pin the pages they look at */
    if ((agentPresences.get(canvasId)?.size ?? 0) > 0 || actions.isCanvasStreaming(canvasId)) return true
    const people = room(canvasId)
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
