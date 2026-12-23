import type { ActorSession } from "./session.js";
/** Overrides for the backend's DURABLE_ACTORS environment settings. */
interface SocketProxyOptions {
    readonly projectId?: string;
    readonly controlPlaneUrl?: string;
    readonly apiKey?: string;
    /** Defaults to 180000 ms; accepts 1000–600000 ms. */
    readonly setupTimeoutMs?: number;
}
interface SocketProxyDependencies {
    readonly fetch?: typeof globalThis.fetch;
}
interface ProxyActor<Metadata = unknown> {
    readonly types?: Metadata;
}
/** Actor access your backend has already authorized. */
type SocketAuthorization<Actors extends Record<string, ProxyActor>> = {
    [Name in keyof Actors & string]: {
        readonly actorName: Name;
        readonly actorId: string;
        readonly metadata: Actors[Name] extends ProxyActor<infer Metadata> ? Metadata : never;
        readonly homeRegion?: string;
    };
}[keyof Actors & string];
/** One actor a browser may call directly for a few minutes, on behalf of `subject`. */
type SessionAuthorization<Actors extends Record<string, ProxyActor>> = {
    [Name in keyof Actors & string]: {
        readonly actorName: Name;
        readonly actorId: string;
        /** Your user's ID. The actor reads it as `this.caller.subject`. */
        readonly subject: string;
        /** JSON the actor reads as `this.caller.metadata`, such as the user's role. */
        readonly metadata?: unknown;
        /** Defaults to 300000 ms, the longest a session lasts; accepts 10000–300000 ms. */
        readonly ttlMs?: number;
    };
}[keyof Actors & string];
/** Browser connection URL and admission deadline in Unix milliseconds. Treat the URL as a credential. */
interface SocketGrant {
    websocketUrl: string;
    homeRegion: string;
    connectByMs: number;
}
/** Issues browser connection URLs and actor sessions from your backend. */
declare class SocketProxy<Actors extends Record<string, ProxyActor>> {
    private readonly actors;
    private readonly projectId;
    private readonly origin;
    private readonly apiKey;
    private readonly setupTimeoutMs;
    private readonly fetchRequest;
    constructor(actors: Actors, options?: SocketProxyOptions, dependencies?: SocketProxyDependencies);
    /**
     * Call after authenticating the user and checking actor access.
     * Pass `websocketUrl` to the browser's `new WebSocket()`.
     */
    handle(authorization: SocketAuthorization<Actors>): Promise<SocketGrant>;
    /**
     * Call after authenticating the user and checking actor access. Needs the administrative secret.
     * Return the session to the browser's `connectActor({ getSession })` or `createActorSessionTransport({ getSession })`.
     */
    prepareSession(authorization: SessionAuthorization<Actors>): Promise<ActorSession>;
    /**
     * Closes a user's open sockets on one actor with code 4004, or every user's when `subject` is
     * omitted. Needs the administrative secret. Sessions already issued stay valid until they expire.
     */
    revokeSessions(revocation: {
        actorName: keyof Actors & string;
        actorId: string;
        subject?: string;
    }): Promise<{
        revokedBeforeMs: number;
    }>;
}
export { SocketProxy };
export type { ProxyActor, SessionAuthorization, SocketAuthorization, SocketGrant, SocketProxyDependencies, SocketProxyOptions };
