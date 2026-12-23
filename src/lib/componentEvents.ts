import { posthog } from './posthog'

type ComponentAction =
  | 'create'
  | 'go_to_main'
  | 'select_instance'
  | 'insert_instance'
  | 'edit_property'
  | 'reset_overrides'
  | 'swap_instance'
  | 'detach'
  | 'rename'
  | 'edit_description'
  | 'expose_property'
  | 'expose_slot'
  | 'delete'
  | 'restore'
  | 'import'
  | 'pull_update'
  | 'publish_library'
  | 'unpublish_library'
  | 'update_everywhere'

/** One browser event per user action so Replay can find even failed attempts.
 * Keep this outside automatic retries and keep design content out of the payload. */
export function trackComponentInteraction(action: ComponentAction) {
  posthog.capture('component_interacted', { action })
}
