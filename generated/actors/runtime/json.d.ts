type JsonPrimitive = string | number | boolean | null;
type JsonObject = {
    readonly [key: string]: JsonValue;
};
type JsonValue = JsonPrimitive | JsonObject | readonly JsonValue[];
declare function cloneJson(value: unknown, label: string): JsonValue;
declare function serializeJson(value: unknown, label: string): string;
export { cloneJson, serializeJson };
export type { JsonValue };
