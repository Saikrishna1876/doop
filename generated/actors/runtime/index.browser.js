import { createActorStub as sessionStub } from "./stub.js";
// Browsers call actors only through a session transport, which never holds the project secret.
const createActorStub = (actorName, actorId, methods, transport) => {
    if (transport === undefined)
        throw new Error("actors must be used on the server, or with an actor session transport");
    return sessionStub(actorName, actorId, methods, transport);
};
const createActorTransport = () => {
    throw new Error("actors must be used on the server");
};
const SocketProxy = class {
    constructor() {
        throw new Error("ActorProxy must be used on the server");
    }
};
export { createActorStub, createActorTransport, SocketProxy };
export { createActorSessionTransport } from "./session.js";
export { connectActor } from "./connection.js";
export { ActorInvocationError, ActorSessionRejectedError } from "./errors.js";
