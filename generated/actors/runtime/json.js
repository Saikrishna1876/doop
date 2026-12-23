import { ActorSerializationError } from "./errors.js";
function cloneJson(value, label) {
    return JSON.parse(serializeJson(value, label));
}
function serializeJson(value, label) {
    try {
        const encoded = JSON.stringify(value);
        if (encoded === undefined)
            throw new ActorSerializationError(`${label} must be JSON serializable`);
        return encoded;
    }
    catch (error) {
        if (error instanceof ActorSerializationError)
            throw error;
        throw new ActorSerializationError(`${label} must be JSON serializable`, { cause: error });
    }
}
export { cloneJson, serializeJson };
