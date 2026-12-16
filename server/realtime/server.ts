import { landingPageOf } from '../componentLibrary.ts'
import { canvasPages } from '../../shared/pages.ts'
import { fromNodeHeaders } from 'better-auth/node'
import { WebSocketServer, WebSocket } from 'ws'
import { store } from '../store.ts'
import * as actions from '../actions.ts'
import { avatarUrl } from '../../shared/avatar.ts'
import { canvasAccessFor, canvasRole, guestCanvasRole, roomMessageNeeds } from '../access.ts'
import { roleAllows } from '../../shared/canvasRole.ts'
import { auth } from '../auth.ts'
import * as workspaces from '../workspaces.ts'
import { beginOperation, endOperation } from '../workBudget.ts'
import * as demo from '../demo.ts'
import { teamOfCanvas } from '../customAgents.ts'
import { colorFor } from '../../shared/types.ts'
import { clientMessageSchema } from '../../shared/roomSchemas.ts'
import type { Canvas, ClientMessage, ElementComment, Presence } from '../../shared/types.ts'
import { forgetTokens, rememberTokens, type SentFrames } from '../legacyFrames.ts'
import { joinPage, canvasForInit, sendPage, shownPages } from './pages.ts'
import { joinMark, held, heldChars } from './access.ts'
import { connectionFor, joinConnection, leaveConnection, room, guestPresence, joining, connRole } from './rooms.ts'
import { send, broadcast } from './delivery.ts'
import { agentPresences } from './presence.ts'
import { BUILD_ID } from '../buildId.ts'

export function attachRealtime(wss: WebSocketServer) {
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
    joinConnection({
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
      canvas: {
        ...shown,
        role,
        landingPageId: landingPageOf(canvas),
        team: teamOfCanvas(canvas),
        frameStatuses: workspaces.frameStatusesOf(canvas.workspaceId),
      },
      loadedPageIds: opened.loadedPageIds,
      presences: [
        ...[...room(canvasId)].filter((c) => c.ws !== ws && !c.silent).map((c) => guestPresence(c.presence)),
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
      const conn = connectionFor(ws)

      if (msg.type === 'join') {
        /* one join per socket (the browser opens a new socket for another canvas): a second one
         would carry what the first room held into the next */
        if (connectionFor(ws) || joining.has(ws)) {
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
          joinConnection({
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
          const others = [...room(msg.canvasId)].filter((c) => c.ws !== ws && !c.silent).map((c) => c.presence)
          const agents = [...(agentPresences.get(msg.canvasId)?.values() ?? [])]
          send(ws, {
            type: 'init',
            canvas: {
              ...opened.canvas,
              role,
              approver: approver && !silent,
              landingPageId: landingPageOf(canvas),
              team: teamOfCanvas(canvas),
              frameStatuses: workspaces.frameStatusesOf(canvas.workspaceId),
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
            import('../resident.ts').then((r) => r.onFeedback(msg.canvasId)).catch(() => {})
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
      const conn = connectionFor(ws)
      if (!conn) return
      leaveConnection(ws)
      if (!conn.composes && ![...room(conn.canvasId)].some((c) => !c.composes)) forgetTokens(conn.canvasId)
      if (conn.silent) return // never announced a join, so nothing to leave
      broadcast(conn.canvasId, { type: 'presence:leave', clientId: conn.presence.clientId })
    })
  })
}
