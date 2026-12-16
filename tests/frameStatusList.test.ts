import { describe, expect, it } from 'vitest'
import { DEFAULT_FRAME_STATUSES, type FrameStatus } from '../shared/frameStatuses'
import { addToCategory, moveInCategory, patchStatus, removeStatus } from '../src/lib/frameStatusList'

const review2: FrameStatus = { id: 'r2', name: 'In QA', color: '#6366f1', category: 'review' }
const list = addToCategory(DEFAULT_FRAME_STATUSES, review2)
const ids = (l: readonly FrameStatus[]) => l.map((s) => s.id)

describe('frame status list edits', () => {
  it('adds a status after the last of its category', () => {
    expect(ids(list)).toEqual(['draft', 'review', 'r2', 'approved', 'done'])
  })

  it('moves a status only among its own category', () => {
    expect(ids(moveInCategory(list, 'r2', -1))).toEqual(['draft', 'r2', 'review', 'approved', 'done'])
    /* the first review status cannot step up into draft, nor the last down into approved */
    expect(moveInCategory(list, 'review', -1)).toBe(list)
    expect(moveInCategory(list, 'r2', 1)).toBe(list)
    expect(moveInCategory(list, 'missing', 1)).toBe(list)
  })

  it('patches and removes by id', () => {
    expect(patchStatus(list, 'r2', { name: 'QA' }).find((s) => s.id === 'r2')?.name).toBe('QA')
    expect(ids(removeStatus(list, 'r2'))).toEqual(ids(DEFAULT_FRAME_STATUSES))
  })
})
