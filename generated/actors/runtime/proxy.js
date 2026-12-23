import { ActorProtocolError, ActorSerializationError, ActorValidationError } from "./errors.js";
import { isRecord } from "./http.js";
import { authorizationHeaders, configuredSettings, environmentSettings, projectActorPath, validateActorComponent } from "./settings.js";
/** Issues browser connection URLs and actor sessions from your backend. */
class SocketProxy {
    actors;
    projectId;
    origin;
    apiKey;
    setupTimeoutMs;
    fetchRequest;
    constructor(actors, options = {}, dependencies = {}) {
        this.actors = actors;
        this.setupTimeoutMs = options.setupTimeoutMs ?? 180000;
        if (!Number.isSafeInteger(this.setupTimeoutMs) || this.setupTimeoutMs < 1000 || this.setupTimeoutMs > 600000)
            throw new Error("Socket setup timeout must be between one second and ten minutes");
        const settings = configuredSettings(proxySettings(options));
        this.origin = settings.controlPlaneUrl;
        this.apiKey = settings.credential;
        this.projectId = settings.projectId;
        this.fetchRequest = dependencies.fetch ?? ((input, init) => globalThis.fetch(input, init));
    }
    /**
     * Call after authenticating the user and checking actor access.
     * Pass `websocketUrl` to the browser's `new WebSocket()`.
     */
    async handle(authorization) {
        const actorName = validateActorComponent("actor name", authorization.actorName);
        const actorId = validateActorComponent("actor ID", authorization.actorId);
        if (!Object.hasOwn(this.actors, actorName))
            throw new Error(`Unknown actor name: ${actorName}`);
        const metadata = socketMetadata(authorization.metadata);
        const homeRegion = authorization.homeRegion === undefined
            ? undefined
            : validateActorComponent("home region", authorization.homeRegion);
        const response = await this.fetchRequest(`${this.origin}${projectActorPath(this.projectId, actorName, actorId)}/find-websocket`, {
            method: "POST",
            redirect: "manual",
            headers: { ...authorizationHeaders(this.apiKey), "content-type": "application/json" },
            body: JSON.stringify({ metadata, homeRegion }),
            signal: AbortSignal.timeout(this.setupTimeoutMs)
        });
        if (!response.ok)
            throw new Error(`WebSocket authorization could not be issued (HTTP ${response.status})`);
        return socketGrant(await response.json());
    }
    /**
     * Call after authenticating the user and checking actor access. Needs the administrative secret.
     * Return the session to the browser's `connectActor({ getSession })` or `createActorSessionTransport({ getSession })`.
     */
    async prepareSession(authorization) {
        const actorName = validateActorComponent("actor name", authorization.actorName);
        if (!Object.hasOwn(this.actors, actorName))
            throw new Error(`Unknown actor name: ${actorName}`);
        const ttlMs = authorization.ttlMs ?? 300_000;
        if (!Number.isSafeInteger(ttlMs) || ttlMs < 10_000 || ttlMs > 300_000)
            throw new Error("Session lifetime must be between ten seconds and five minutes");
        const response = await this.fetchRequest(`${this.origin}/v1/projects/${encodeURIComponent(this.projectId)}/sessions`, {
            method: "POST",
            redirect: "manual",
            headers: { ...authorizationHeaders(this.apiKey), "content-type": "application/json" },
            body: JSON.stringify({
                subject: authorization.subject,
                expiresAtMs: Date.now() + ttlMs,
                actorName,
                actorId: validateActorComponent("actor ID", authorization.actorId),
                metadata: authorization.metadata
            }),
            signal: AbortSignal.timeout(this.setupTimeoutMs)
        });
        if (!response.ok)
            throw new Error(`Actor session could not be issued (HTTP ${response.status})`);
        return actorSession(await response.json(), this.projectId, this.origin);
    }
    /**
     * Closes a user's open sockets on one actor with code 4004, or every user's when `subject` is
     * omitted. Needs the administrative secret. Sessions already issued stay valid until they expire.
     */
    async revokeSessions(revocation) {
        const actorName = validateActorComponent("actor name", revocation.actorName);
        const actorId = validateActorComponent("actor ID", revocation.actorId);
        const response = await this.fetchRequest(`${this.origin}${projectActorPath(this.projectId, actorName, actorId)}/revoke-sessions`, {
            method: "POST",
            redirect: "manual",
            headers: { ...authorizationHeaders(this.apiKey), "content-type": "application/json" },
            body: JSON.stringify({ subject: revocation.subject }),
            signal: AbortSignal.timeout(this.setupTimeoutMs)
        });
        if (!response.ok)
            throw new Error(`Actor sessions could not be revoked (HTTP ${response.status})`);
        return response.json();
    }
}
function proxySettings(options) {
    const environment = environmentSettings();
    const controlPlaneUrl = options.controlPlaneUrl ?? environment.controlPlaneUrl;
    const apiKey = options.apiKey ?? environment.apiKey;
    return {
        projectId: options.projectId ?? environment.projectId,
        controlPlaneUrl: controlPlaneUrl ?? "http://127.0.0.1:7100",
        apiKey
    };
}
export { SocketProxy };
function socketGrant(value) {
    if (!isRecord(value) ||
        typeof value.websocketUrl !== "string" ||
        !URL.canParse(value.websocketUrl) ||
        !/^wss?:$/u.test(new URL(value.websocketUrl).protocol) ||
        typeof value.homeRegion !== "string" ||
        !value.homeRegion ||
        !Number.isSafeInteger(value.connectByMs))
        throw new ActorProtocolError("invalid WebSocket authorization response");
    return {
        websocketUrl: value.websocketUrl,
        homeRegion: value.homeRegion,
        connectByMs: value.connectByMs
    };
}
function actorSession(value, projectId, controlPlaneUrl) {
    if (!isRecord(value) || typeof value.token !== "string" || !Number.isSafeInteger(value.expiresAtMs))
        throw new ActorProtocolError("invalid actor session response");
    // The runtime's public URL, which browsers reach even when this backend uses an internal address.
    const publicUrl = typeof value.controlPlaneUrl === "string" ? value.controlPlaneUrl : controlPlaneUrl;
    return { projectId, controlPlaneUrl: publicUrl, token: value.token, expiresAtMs: value.expiresAtMs };
}
function socketMetadata(value) {
    let encoded;
    try {
        encoded = JSON.stringify(value);
        if (!isJsonValue(value))
            throw new Error("invalid JSON value");
    }
    catch (error) {
        throw new ActorSerializationError("socket metadata must be a JSON value", { cause: error });
    }
    if (new TextEncoder().encode(encoded).length > 16 * 1024)
        throw new ActorValidationError("socket metadata exceeds 16384 bytes");
    return value;
}
function isJsonValue(value) {
    if (value === null || typeof value === "string" || typeof value === "boolean")
        return true;
    if (typeof value === "number")
        return Number.isFinite(value);
    if (Array.isArray(value))
        return Array.from(value).every(isJsonValue);
    return (isRecord(value) &&
        [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
        Object.values(value).every(isJsonValue));
}
