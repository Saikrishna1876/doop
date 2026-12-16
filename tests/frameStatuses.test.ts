import { describe, expect, it } from 'vitest'
import {
  clearsStatus,
  findFrameStatus,
  frameStatusOf,
  isApproved,
  parseFrameStatuses,
  reopenedRecord,
  requestedStatus,
  statusRecord,
  statusView,
  type FrameStatus,
} from '../shared/frameStatuses.ts'
import { triggerMatchesStatus } from '../shared/automations.ts'
import type { FrameApproval } from '../shared/types'

const TEAM: FrameStatus[] = [
  { id: 'todo', name: 'Backlog', color: '#9c9b99', category: 'draft' },
  { id: 'wip', name: 'In progress', color: '#6366f1', category: 'draft' },
  { id: 'rev', name: 'Ready for review', color: '#d97706', category: 'review' },
  { id: 'ok', name: 'Approved', color: '#16a34a', category: 'approved' },
  { id: 'shipped', name: 'Implemented', color: '#0177d3', category: 'done' },
]

function record(extra: Partial<FrameApproval>): FrameApproval {
  return {
    status: 'ready_for_dev',
    approvedBy: 'Ada',
    approvedByUserId: 'u1',
    approvedAt: 1,
    approvedFrameUpdatedAt: 1,
    ...extra,
  }
}

describe('frame statuses (shared)', () => {
  it('reads legacy approvals by category', () => {
    expect(frameStatusOf(null, TEAM).id).toBe('todo')
    expect(frameStatusOf(record({ status: 'ready_for_dev' }), TEAM).id).toBe('ok')
    expect(frameStatusOf(record({ status: 'needs_review' }), TEAM).id).toBe('rev')
  })

  it('falls back to the first of its category when its own status is gone', () => {
    const gone = record({ statusId: 'deleted', category: 'done' })
    expect(frameStatusOf(gone, TEAM).id).toBe('shipped')
    expect(isApproved(gone)).toBe(true)
  })

  it('finds a status by id, name, category or legacy value', () => {
    expect(findFrameStatus(TEAM, 'shipped')?.name).toBe('Implemented')
    expect(findFrameStatus(TEAM, 'in PROGRESS')?.id).toBe('wip')
    expect(findFrameStatus(TEAM, 'review')?.id).toBe('rev')
    expect(findFrameStatus(TEAM, 'ready_for_dev')?.id).toBe('ok')
    expect(findFrameStatus(TEAM, 'draft')?.id).toBe('todo')
    expect(findFrameStatus(TEAM, 'nope')).toBeUndefined()
    for (const inherited of ['constructor', '__proto__', 'toString'])
      expect(findFrameStatus(TEAM, inherited)).toBeUndefined()
  })

  it('validates a workspace list and orders it by category', () => {
    expect(parseFrameStatuses([...TEAM].reverse())).toEqual(TEAM.slice(0, 2).reverse().concat(TEAM.slice(2)))
    expect(parseFrameStatuses(TEAM.filter((s) => s.category !== 'done'))).toBe('keep at least one done status')
    expect(parseFrameStatuses([...TEAM, { ...TEAM[0], id: 'other' }])).toMatch(/two statuses are called/)
    expect(parseFrameStatuses([...TEAM, { ...TEAM[0], name: 'Other' }])).toMatch(/share the id/)
    expect(parseFrameStatuses([{ ...TEAM[0], color: 'red' }, ...TEAM.slice(1)])).toMatch(/colour/)
    expect(parseFrameStatuses([{ ...TEAM[0], category: 'blocked' }, ...TEAM.slice(1)])).toMatch(/category/)
  })

  it('fires approval triggers on the approved category, or on the statuses named', () => {
    const trigger = { type: 'approval' as const, canvasId: 'c' }
    expect(triggerMatchesStatus(trigger, record({ statusId: 'ok', category: 'approved' }), TEAM)).toBe(true)
    expect(triggerMatchesStatus(trigger, record({ statusId: 'shipped', category: 'done' }), TEAM)).toBe(false)
    expect(triggerMatchesStatus(trigger, record({ status: 'ready_for_dev' }), TEAM)).toBe(true)
    const shipped = { ...trigger, statusIds: ['shipped'] }
    expect(triggerMatchesStatus(shipped, record({ statusId: 'shipped', category: 'done' }), TEAM)).toBe(true)
    expect(triggerMatchesStatus(shipped, record({ statusId: 'ok', category: 'approved' }), TEAM)).toBe(false)
    /* an edit that reopened a sign-off is not an entry into review */
    const review = { ...trigger, statusIds: ['rev'] }
    expect(
      triggerMatchesStatus(review, record({ status: 'needs_review', category: 'review', reopened: true }), TEAM),
    ).toBe(false)
    expect(triggerMatchesStatus(review, record({ statusId: 'rev', category: 'review' }), TEAM)).toBe(true)
  })

  it('keeps the record shape in one place: no record for the first draft, a dated one otherwise', () => {
    const by = { user: { id: 'u1', name: 'Ada' }, at: 5, frameUpdatedAt: 4 }
    expect(clearsStatus(TEAM[0]!, TEAM)).toBe(true)
    expect(clearsStatus(TEAM[1]!, TEAM)).toBe(false)
    expect(statusRecord(TEAM[0]!, TEAM, by)).toBeNull()
    expect(statusRecord(TEAM[1]!, TEAM, by)).toEqual(
      record({ status: 'draft', statusId: 'wip', category: 'draft', approvedAt: 5, approvedFrameUpdatedAt: 4 }),
    )
    expect(statusRecord(TEAM[3]!, TEAM, { ...by, agentName: 'Claude' })).toMatchObject({
      status: 'ready_for_dev',
      approvedVia: 'Claude',
    })
  })

  it('reopens a sign-off as the first review status, keeping who signed it off', () => {
    const reopened = reopenedRecord(record({ statusId: 'shipped', category: 'done' }))
    expect(reopened).toEqual(record({ status: 'needs_review', category: 'review', reopened: true }))
    expect(frameStatusOf(reopened, TEAM).id).toBe('rev')
    expect(statusView(reopened, TEAM)).toEqual({
      status: 'Ready for review',
      statusCategory: 'review',
      approvalStatus: 'needs_review',
    })
  })

  it('reads a request by statusId, else by the older ready_for_dev / draft', () => {
    expect(requestedStatus(TEAM, { statusId: 'wip' })?.id).toBe('wip')
    expect(requestedStatus(TEAM, { statusId: 'gone' })).toBeUndefined()
    expect(requestedStatus(TEAM, { status: 'ready_for_dev' })?.id).toBe('ok')
    expect(requestedStatus(TEAM, { status: 'draft' })?.id).toBe('todo')
    /* only the two old values: a name is a statusId's job */
    expect(requestedStatus(TEAM, { status: 'Approved' })).toBeUndefined()
  })
})
