import { defineConfig } from 'drizzle-kit'

/** Migration generation for the canvas actor's SQLite: `bun run actors:migrations`
 *  after editing actors/actor-db/schema.ts. The actor applies them itself when it
 *  wakes (`migrate` in actors/actor.ts), never drizzle-kit. */
export default defineConfig({
  dialect: 'sqlite',
  driver: 'durable-sqlite',
  schema: './actors/actor-db/schema.ts',
  out: './actors/actor-db/migrations',
})
