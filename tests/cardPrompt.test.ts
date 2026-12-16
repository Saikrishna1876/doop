import { MAX_CARD_TARGETS } from '../shared/cardScope.ts'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/* The queue mirrors into Postgres and broadcasts; this test only cares about
   the text a card carries. */
vi.mock('../server/db/persist.ts', () => ({
  readTasks: async () => ({ tasks: [], feedback: [] }),
  saveTask: () => {},
  saveFeedback: () => {},
  saveComment: () => {},
  readComments: async () => [],
  hasOpenAgentComments: async () => false,
  saveActivity: () => {},
  saveDecision: () => {},
  saveProposal: () => {},
  saveCanvas: () => {},
  refreshAssetRefs: () => {},
  saveFrame: () => {},
}))

const actions = await import('../server/actions.ts')
const { store } = await import('../server/store.ts')

/**
 * A card's text IS the prompt the resident agent runs on. It used to be cut
 * to 200 characters on the way in, so any instruction past that point never
 * reached the agent. These tests pin that the whole prompt is kept.
 */

const filler = 'this opening is deliberately filler and carries no instruction at all, please ignore it. '
const longPrompt = `${filler.repeat(3)}the real task: create one 600x400 frame named BRIEF OK with a centered black circle.`

let canvasId: string

beforeEach(() => {
  actions.wire(
    () => {},
    () => {},
  )
  actions.hydrateLogs({
    tasks: new Map(),
    feedback: new Map(),
    decisions: new Map(),
    proposals: new Map(),
  })
  canvasId = store.createCanvas('card prompt', 'kevin').id
})

describe('addQueuedCard', () => {
  it('keeps a prompt longer than 200 characters intact', async () => {
    expect(longPrompt.length).toBeGreaterThan(200)
    const card = await actions.addQueuedCard(canvasId, longPrompt, 'kevin')
    expect(card?.status).toBe(longPrompt)
    expect((await actions.tasks(canvasId))[0]?.status).toBe(longPrompt)
  })

  it('caps a pasted document at MAX_CARD_CHARS', async () => {
    const card = await actions.addQueuedCard(canvasId, 'x'.repeat(actions.MAX_CARD_CHARS + 1), 'kevin')
    expect(card?.status.length).toBe(actions.MAX_CARD_CHARS)
  })

  it('treats the same long prompt queued twice as one card', async () => {
    const first = await actions.addQueuedCard(canvasId, longPrompt, 'kevin')
    const again = await actions.addQueuedCard(canvasId, ` ${longPrompt} `, 'kevin')
    expect(again?.id).toBe(first?.id)
    expect(await actions.tasks(canvasId)).toHaveLength(1)
  })

  it('does not merge two prompts that only share their first 200 characters', async () => {
    const a = await actions.addQueuedCard(canvasId, `${filler.repeat(3)}make it red`, 'kevin')
    const b = await actions.addQueuedCard(canvasId, `${filler.repeat(3)}make it blue`, 'kevin')
    expect(b?.id).not.toBe(a?.id)
    expect(await actions.tasks(canvasId)).toHaveLength(2)
  })

  it('carries the selected frame and element as the card scope', async () => {
    const frame = store.createFrame(canvasId, { name: 'Home' }, 'kevin')!
    const card = await actions.addQueuedCard(canvasId, 'make it bolder', 'kevin', undefined, undefined, undefined, {
      frameId: frame.id,
      selector: 'aside:nth-of-type(1)',
    })
    expect(card?.scope).toEqual({ frameId: frame.id, selector: 'aside:nth-of-type(1)' })
    const whole = await actions.addQueuedCard(canvasId, 'make it bolder', 'kevin', undefined, undefined, undefined, {
      frameId: frame.id,
      selector: '   ',
    })
    expect(whole?.scope).toEqual({ frameId: frame.id })
    expect(whole?.id).not.toBe(card?.id)
  })

  it('accepts the full target limit and rejects a larger selection without queuing a partial card', async () => {
    const { id: frameId } = store.createFrame(canvasId, { name: 'Layers' }, 'kevin')!
    const others = Array.from({ length: MAX_CARD_TARGETS - 1 }, (_, i) => ({ frameId, selector: `#layer-${i}` }))
    const queue = async (additionalTargets: typeof others) =>
      await actions.addQueuedCard(canvasId, 'Align the layers', 'kevin', undefined, undefined, undefined, {
        frameId,
        selector: '#last',
        additionalTargets,
      })
    expect((await queue(others))?.scope?.additionalTargets).toEqual(others)
    expect(await queue([...others, { frameId, selector: '#extra' }])).toBeUndefined()
    expect(await actions.tasks(canvasId)).toHaveLength(1)
  })

  it('drops a scope whose frame is not on this canvas', async () => {
    const other = store.createCanvas('elsewhere', 'kevin').id
    const foreign = store.createFrame(other, { name: 'Away' }, 'kevin')!
    const card = await actions.addQueuedCard(canvasId, 'tidy up', 'kevin', undefined, undefined, undefined, {
      frameId: foreign.id,
      selector: 'div',
    })
    expect(card?.scope).toBeUndefined()
    const junk = await actions.addQueuedCard(
      canvasId,
      'tidy up again',
      'kevin',
      undefined,
      undefined,
      undefined,
      'nope',
    )
    expect(junk?.scope).toBeUndefined()
  })
})
