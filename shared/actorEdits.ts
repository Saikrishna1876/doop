/**
 * The fields a browser may change by writing straight to a canvas actor's socket
 * (actors/actor.ts, src/lib/actorFrames.ts): one list for both sides. The actor runs the edit as
 * the `write-frame` command the app API's save runs. A page move is never sent there: it is
 * checked against the canvas's page list, which only the server holds current, so it goes
 * through the app API. Sign-off never goes there either.
 */
export const ACTOR_EDIT_FIELDS = [
  'name',
  'x',
  'y',
  'width',
  'height',
  'html',
  'hidden',
  'locked',
  'z',
  'rotation',
] as const

/** Whether every field of a patch is one of `fields`. */
export function onlyFields(patch: object, fields: readonly string[]): boolean {
  return Object.keys(patch).every((key) => fields.includes(key))
}
