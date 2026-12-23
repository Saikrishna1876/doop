import type { ActorSession } from "./session.js";
import type { ActorRpcTransport } from "./stub.js";
export interface ActorConnectionOptions {
    readonly actorName: string;
    readonly actorId: string;
    /** Fetches a session for this actor from your backend. Throw ActorSessionRejectedError to stop reconnecting. */
    readonly getSession: () => Promise<ActorSession>;
}
export interface ActorConnectionDependencies {
    readonly WebSocket?: new (url: string, protocols: string[]) => WebSocket;
    readonly now?: () => number;
    readonly schedule?: (callback: () => void, delayMs: number) => () => void;
    readonly random?: () => number;
}
export interface ActorConnectionEventMap<Receive = unknown> {
    readonly open: {
        readonly type: "open";
    };
    readonly message: {
        readonly type: "message";
        readonly data: Receive;
    };
    readonly close: {
        readonly type: "close";
        readonly code: number;
        readonly reason: string;
        readonly wasClean: boolean;
    };
    readonly error: {
        readonly type: "error";
    };
}
export interface ActorConnection<Send = unknown, Receive = Send> extends ActorRpcTransport {
    /** WebSocket state: 0 connecting, 1 open, 2 closing, 3 closed. */
    readonly readyState: number;
    /** Sends a message to the actor's `onMessage`, queued until the socket is open. */
    send(data: Send): void;
    close(code?: number, reason?: string): void;
    addEventListener<Type extends keyof ActorConnectionEventMap<Receive>>(type: Type, listener: (event: ActorConnectionEventMap<Receive>[Type]) => void): void;
    removeEventListener<Type extends keyof ActorConnectionEventMap<Receive>>(type: Type, listener: (event: ActorConnectionEventMap<Receive>[Type]) => void): void;
}
/**
 * One WebSocket to one actor, opened with a session from your backend. It carries method calls
 * and actor messages, which the actor handles in the order they are sent. The session is renewed
 * on the open socket 30 seconds before it expires.
 *
 * Each socket close emits `close`. After a drop it reconnects, with `readyState` back at 0, unless
 * the gateway closed it with a code from 4000 to 4099, which leaves it at 3. Calls in flight
 * when the socket closes fail with `outcome_unknown` and are not resent; calls made while disconnected are
 * sent once it reconnects.
 */
export declare class SessionConnection implements ActorConnection {
    private readonly options;
    readyState: number;
    private socket;
    private readonly outbox;
    private readonly calls;
    private readonly listeners;
    private nextCall;
    private attempts;
    private cancelTimer;
    private readonly WebSocket;
    private readonly now;
    private readonly schedule;
    private readonly random;
    constructor(options: ActorConnectionOptions, dependencies?: ActorConnectionDependencies);
    addEventListener<Type extends keyof ActorConnectionEventMap>(type: Type, listener: (event: ActorConnectionEventMap[Type]) => void): void;
    removeEventListener<Type extends keyof ActorConnectionEventMap>(type: Type, listener: (event: ActorConnectionEventMap[Type]) => void): void;
    send(data: unknown): void;
    invoke(actorName: string, actorId: string, method: string, args: readonly unknown[]): Promise<unknown>;
    close(code?: number, reason?: string): void;
    private get stopped();
    private connect;
    private opened;
    private write;
    private receive;
    private settle;
    private dropped;
    private retry;
    private scheduleRenewal;
    private renew;
    private stop;
    private emit;
}
/** Opens a connection to one actor for a browser or another untrusted client. */
export declare function connectActor<Send = unknown, Receive = Send>(options: ActorConnectionOptions): ActorConnection<Send, Receive>;
