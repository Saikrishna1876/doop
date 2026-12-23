import type { DrizzleMigrations } from 'durable-actors/drizzle'

/** drizzle-kit writes migrations.js (the durable-sqlite driver's bundle); this types it for actors/actor.ts. */
declare const migrations: DrizzleMigrations
export default migrations
