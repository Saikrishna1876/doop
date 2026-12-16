import { rateLimiter } from '../rateLimit.ts'

/* Import one page immediately, or discover + import a user-reviewed set of
   same-site pages. Discovery and capture are separate requests on purpose:
   nothing gets added to the canvas until the user confirms the page list. */
const imports = rateLimiter({ limit: 5, windowMs: 60_000 })

export function takeImportSlot(userId: string): boolean {
  return imports.take(userId)
}
