import { reportError } from './errorReports.ts'
import express from 'express'
import { store } from './store.ts'
import { getUserName } from './auth.ts'
import { getWorkspace, isActive, linkSharingAllowed, personalCanvasHome, planRequired } from './workspaces.ts'
import { isCommunityCategory, type Canvas, type CommunityItem } from '../shared/types.ts'
import { withWireComponents } from '../shared/components.ts'
import { readPublishedCanvases, type PublishedRow } from './canvasRows.ts'

/**
 * The community gallery, mounted at /api/community (behind the session gate
 * in index.ts). Owners opt a canvas in from the share modal; everyone
 * signed in can browse the listings and copy one into their own account.
 *
 * Deliberately NOT a change to canAccessCanvas: a published canvas is still
 * private to its collaborators. The gallery hands out frame ids (which the
 * public /i/ image pipeline already renders for anyone holding one) and
 * fresh copies — never the source canvas, its HTML, or a seat in its room.
 */
export const communityRouter = express.Router()

const MAX_DESCRIPTION = 280

/** What a canvas must have to be worth listing: at least one frame the
 *  owner (or their agents) actually made, not just the welcome tour. */
export function publishableFrames(canvas: Canvas) {
  return canvas.frames.filter((frame) => !frame.demo)
}

export function parseListing(body: unknown): { description: string; category: CommunityItem['category'] } | string {
  const { description, category } = (body ?? {}) as { description?: unknown; category?: unknown }
  if (!isCommunityCategory(category)) return 'category must be one of the gallery shelves'
  if (description !== undefined && typeof description !== 'string') return 'description must be text'
  const clean = (description ?? '').trim()
  if (clean.length > MAX_DESCRIPTION) return `description must be ${MAX_DESCRIPTION} characters or fewer`
  return { description: clean, category }
}

/** A listing from the server's copy of its canvas, which is ahead of its rows (a rename, a frame,
 *  a copy just made); null once it is withdrawn. */
function heldListing(canvas: Canvas): PublishedRow | null {
  if (canvas.publishedAt === undefined) return null
  return {
    id: canvas.id,
    name: canvas.name,
    ...(canvas.ownerId ? { ownerId: canvas.ownerId } : {}),
    ...(canvas.workspaceId ? { workspaceId: canvas.workspaceId } : {}),
    ...(canvas.description ? { description: canvas.description } : {}),
    ...(canvas.category ? { category: canvas.category } : {}),
    publishedAt: canvas.publishedAt,
    updatedAt: canvas.updatedAt,
    copyCount: canvas.copyCount ?? 0,
    /* every real frame, oldest first — the preview modal promises the whole
       design, and ids plus sizes are cheap enough to ship for all of them */
    frames: publishableFrames(canvas)
      .slice()
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((frame) => ({ id: frame.id, name: frame.name, width: frame.width, height: frame.height })),
  }
}

async function toItem(listing: PublishedRow): Promise<CommunityItem> {
  return {
    id: listing.id,
    name: listing.name,
    ...(listing.description ? { description: listing.description } : {}),
    category: listing.category ?? 'other',
    authorName: (listing.ownerId && (await getUserName(listing.ownerId))) || 'Unknown',
    publishedAt: listing.publishedAt,
    updatedAt: listing.updatedAt,
    copyCount: listing.copyCount,
    frames: listing.frames,
  }
}

/** Every listing, newest first: from the canvases' rows, and for a canvas the server holds from
 *  its copy, which is ahead of them. Sorting by trend is the client's choice — the whole gallery
 *  is small enough to ship at once. */
communityRouter.get('/', async (_req, res) => {
  const listed = (await readPublishedCanvases()).flatMap((row) => {
    const held = store.getCanvas(row.id)
    const listing = held ? heldListing(held) : row
    return listing?.frames.length && linkSharingAllowed(listing.workspaceId) ? [listing] : []
  })
  res.json(await Promise.all(listed.map(toItem)))
})

/** Copy a listing into the caller's account. The copy keeps the listing's
 *  name and drops the welcome tour; the source stays untouched apart from
 *  its copy count. */
communityRouter.post('/:id/copy', async (req, res) => {
  const source = store.getCanvas(req.params.id)
  if (!source || source.publishedAt === undefined || !linkSharingAllowed(source.workspaceId))
    return res.status(404).json({ error: 'not in the gallery' })
  /* where the person's new canvases go: their personal space, or the workspace
     that keeps every canvas of theirs */
  const home = personalCanvasHome(req.user!.id)
  if (home === 'ambiguous')
    return res.status(400).json({
      error: 'personal_canvases_off',
      message: 'your workspaces keep every canvas: move a copy in from one of them',
    })
  const homeWorkspace = home ? getWorkspace(home.workspaceId) : undefined
  if (homeWorkspace && !isActive(homeWorkspace)) return planRequired(res, homeWorkspace)
  try {
    const copy = await store.duplicateCanvas(source.id, req.user!.id, req.user!.name, {
      name: source.name,
      dropDemo: true,
      ...(homeWorkspace ? { workspaceId: homeWorkspace.id } : {}),
    })
    if (!copy) return res.status(404).json({ error: 'not in the gallery' })
    store.recordCommunityCopy(source.id)
    res.json(withWireComponents(copy))
  } catch (error) {
    reportError(error, { where: 'community.copy', req })
    res.status(500).json({ error: 'could not copy this design' })
  }
})
