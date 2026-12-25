import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import Stripe from 'stripe'
import { Client, startServer, type Server } from './harness.ts'
import { startStripe, subscriptionObject, type StripeStandIn } from './stripeStandIn.ts'
import {
  billedSeats,
  isWorkspaceActive,
  parseSeats,
  workspaceStatusFrom,
  TEAM_SEAT_PRICE,
  seatPerMonth,
  formatUsd,
} from '../shared/billing.ts'

/**
 * Billing-gated workspaces: with Stripe configured a fresh workspace cannot
 * grow until a subscription exists. The subscription arrives the way it
 * does in production — a signed webhook — built here with Stripe's own
 * test-signature helper, and the calls the server makes go to a stand-in on
 * this machine (stripeStandIn.ts), so nothing touches the network.
 */

const WEBHOOK_SECRET = 'whsec_test_doop'

let server: Server
let stripe: StripeStandIn

beforeAll(async () => {
  stripe = await startStripe()
  server = await startServer({
    STRIPE_API_URL: stripe.url,
    STRIPE_SECRET_KEY: 'sk_test_doop_fake',
    STRIPE_WEBHOOK_SECRET: WEBHOOK_SECRET,
    STRIPE_PRICE_TEAM_MONTHLY: 'price_month',
    STRIPE_PRICE_TEAM_YEARLY: 'price_year',
  })
}, 70_000)

afterAll(async () => {
  await server?.stop()
  stripe?.stop()
})

/** The billing fields of a workspace as Postgres holds them. */
const billingRow = async (id: string) =>
  (
    await server.sql(
      `select status, seats, seats_bought, stripe_customer_id, stripe_subscription_id from workspaces where id = '${id}'`,
    )
  )[0]

describe('plan catalogue', () => {
  it('prices a seat at roughly $20 a month', () => {
    expect(TEAM_SEAT_PRICE.month).toBe(2000)
    expect(seatPerMonth('year')).toBe(1600)
    expect(formatUsd(2000)).toBe('$20')
    expect(formatUsd(1650)).toBe('$16.50')
  })

  it('bills the seats bought, or the people when there are more of them', () => {
    expect(billedSeats(5, 2)).toBe(5)
    expect(billedSeats(2, 5)).toBe(5)
    expect(billedSeats(1, 0)).toBe(1)
    expect([parseSeats(3), parseSeats(0), parseSeats(501), parseSeats(2.5), parseSeats('3')]).toEqual([
      3,
      null,
      null,
      null,
      null,
    ])
  })

  it('folds Stripe statuses into the product’s', () => {
    expect(workspaceStatusFrom('active')).toBe('active')
    expect(workspaceStatusFrom('trialing')).toBe('trialing')
    expect(workspaceStatusFrom('past_due')).toBe('past_due')
    expect(workspaceStatusFrom('unpaid')).toBe('past_due')
    expect(workspaceStatusFrom('canceled')).toBe('canceled')
    expect(workspaceStatusFrom('incomplete')).toBe('inactive')
    expect(isWorkspaceActive('past_due')).toBe(true)
    expect(isWorkspaceActive('canceled')).toBe(false)
  })
})

/** A subscription event as Stripe would deliver it, signed with the test secret. */
function subscriptionEvent(
  id: string,
  type: string,
  created: number,
  sub: { workspaceId: string; status: string; seats?: number; periodEnd?: number; subId?: string },
) {
  const payload = JSON.stringify({
    id,
    object: 'event',
    type,
    created,
    data: { object: subscriptionObject(sub.subId ?? 'sub_test_1', { ...sub, quantity: sub.seats ?? 0 }) },
  })
  return deliver(payload)
}

/** Send the webhook a payload, signed with the test secret. */
function deliver(payload: string) {
  const signature = new Stripe('sk_test_doop_fake').webhooks.generateTestHeaderString({
    payload,
    secret: WEBHOOK_SECRET,
  })
  return fetch(`${server.base}/stripe/webhook`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'stripe-signature': signature },
    body: payload,
  })
}

describe('workspaces behind Stripe', () => {
  let owner: Client
  let mate: Client
  let workspaceId: string
  let seatCoId: string
  const t0 = Math.floor(Date.now() / 1000)

  beforeAll(async () => {
    owner = new Client(server)
    mate = new Client(server)
    await owner.signUp('bill-owner@test.dev', 'Owner')
    await mate.signUp('bill-mate@test.dev', 'Mate')
  })

  it('reports billing as enabled with both intervals', async () => {
    const plans = await (await owner.get('/api/billing/plans')).json()
    expect(plans.enabled).toBe(true)
    expect(plans.intervals).toEqual(['month', 'year'])
    expect(plans.plans.map((p: { id: string }) => p.id)).toEqual(['free', 'team', 'enterprise'])
  })

  it('a new workspace is a shell: it cannot grow until paid', async () => {
    const ws = await (await owner.post('/api/workspaces', { name: 'Paid Co' })).json()
    workspaceId = ws.id
    expect(ws.active).toBe(false)
    expect(ws.status).toBe('inactive')

    const invite = await owner.post(`/api/workspaces/${workspaceId}/members`, { email: 'bill-mate@test.dev' })
    expect(invite.status).toBe(402)
    expect((await invite.json()).error).toBe('workspace_plan_required')
    const create = await owner.post('/api/canvases', { name: 'Nope', workspaceId })
    expect(create.status).toBe(402)
    const personal = await (await owner.post('/api/canvases', { name: 'Mine' })).json()
    const move = await owner.req(`/api/canvases/${personal.id}/workspace`, {
      method: 'PUT',
      body: JSON.stringify({ workspaceId }),
    })
    expect(move.status).toBe(402)
    expect((await (await owner.get('/api/me')).json()).plan).toBe('free')
  })

  it('rejects an unsigned webhook', async () => {
    const res = await fetch(`${server.base}/stripe/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'customer.subscription.updated' }),
    })
    expect(res.status).toBe(400)
  })

  it('a signed subscription event activates the workspace', async () => {
    const periodEnd = t0 + 30 * 86_400
    const res = await subscriptionEvent('evt_1', 'customer.subscription.updated', t0, {
      workspaceId,
      status: 'active',
      seats: 3,
      periodEnd,
    })
    expect(res.status, await res.clone().text()).toBe(200)

    const ws = await (await owner.get(`/api/workspaces/${workspaceId}`)).json()
    expect(ws.status).toBe('active')
    expect(ws.active).toBe(true)
    expect(ws.plan).toBe('team')
    expect(ws.interval).toBe('month')
    expect(ws.seats).toBe(3)
    expect(ws.currentPeriodEnd).toBe(periodEnd * 1000)
    expect(ws.billing).toEqual({ enabled: true, portal: true })
    expect((await (await owner.get('/api/me')).json()).plan).toBe('team')

    /* and now it grows */
    expect(
      (await owner.post(`/api/workspaces/${workspaceId}/members`, { email: 'bill-mate@test.dev', role: 'admin' }))
        .status,
    ).toBe(200)
    expect((await owner.post('/api/canvases', { name: 'Yes', workspaceId })).status).toBe(200)
    /* a pending invite for someone who has not signed up yet */
    expect((await owner.post(`/api/workspaces/${workspaceId}/members`, { email: 'pending@test.dev' })).status).toBe(200)
  })

  it('refuses a second checkout while a subscription is live, and billing is the owner’s', async () => {
    const again = await owner.post(`/api/workspaces/${workspaceId}/billing/checkout`, { interval: 'month' })
    expect(again.status).toBe(409)
    /* the admin runs the people list, not the bill */
    expect((await mate.post(`/api/workspaces/${workspaceId}/billing/checkout`, { interval: 'month' })).status).toBe(403)
    expect((await mate.post(`/api/workspaces/${workspaceId}/billing/portal`)).status).toBe(403)
  })

  it('the owner picks the seats they pay for; nobody else can, and the pick is checked', async () => {
    const put = (who: Client, id: string, seats: unknown) =>
      who.req(`/api/workspaces/${id}/billing/seats`, { method: 'PUT', body: JSON.stringify({ seats }) })
    /* not paid yet: nothing to tell Stripe, the choice is kept for checkout */
    const fresh = await (await owner.post('/api/workspaces', { name: 'Seat Co' })).json()
    seatCoId = fresh.id
    const res = await put(owner, fresh.id, 10)
    expect(res.status).toBe(200)
    expect((await res.json()).seatsBought).toBe(10)
    expect((await (await owner.get(`/api/workspaces/${fresh.id}`)).json()).seatsBought).toBe(10)
    expect((await put(owner, fresh.id, 0)).status).toBe(400)
    expect((await put(owner, fresh.id, 'many')).status).toBe(400)
    expect((await put(mate, workspaceId, 4)).status).toBe(403)
    /* a checkout asking for nonsense seats is refused before Stripe is asked */
    const bad = await owner.post(`/api/workspaces/${fresh.id}/billing/checkout`, { interval: 'month', seats: -2 })
    expect(bad.status).toBe(400)
  })

  it('a seat change Stripe refuses is reported and nothing changes', async () => {
    const before = await billingRow(workspaceId)
    expect(before).toMatchObject({ seats: 3, seats_bought: 1 })
    stripe.refuses = true
    const res = await owner.put(`/api/workspaces/${workspaceId}/billing/seats`, { seats: 7 })
    stripe.refuses = false
    expect(res.status).toBe(502)
    expect(await billingRow(workspaceId)).toEqual(before)
    expect((await (await owner.get(`/api/workspaces/${workspaceId}`)).json()).seatsBought).toBe(1)
  })

  it('a canceled subscription freezes growth but keeps the canvases open', async () => {
    const res = await subscriptionEvent('evt_2', 'customer.subscription.deleted', t0 + 10, {
      workspaceId,
      status: 'canceled',
    })
    expect(res.status).toBe(200)
    const ws = await (await owner.get(`/api/workspaces/${workspaceId}`)).json()
    expect(ws.status).toBe('canceled')
    expect(ws.active).toBe(false)
    expect((await owner.post('/api/canvases', { name: 'Frozen', workspaceId })).status).toBe(402)
    /* the teammate still opens the canvas made while it was paid */
    const list = await (await mate.get('/api/canvases')).json()
    const inside = list.filter((c: { workspaceId?: string }) => c.workspaceId === workspaceId)
    expect(inside).toHaveLength(1)
    expect((await mate.get(`/api/canvases/${inside[0].id}`)).status).toBe(200)
  })

  it('a late-arriving older event cannot roll the cancellation back', async () => {
    const res = await subscriptionEvent('evt_stale', 'customer.subscription.updated', t0 + 5, {
      workspaceId,
      status: 'active',
      seats: 3,
      periodEnd: t0 + 30 * 86_400,
    })
    expect(res.status).toBe(200)
    const ws = await (await owner.get(`/api/workspaces/${workspaceId}`)).json()
    expect(ws.status).toBe('canceled')
    expect(ws.active).toBe(false)
  })

  it('an invite is kept while the workspace is lapsed and honoured on reactivation', async () => {
    const pending = new Client(server)
    await pending.signUp('pending@test.dev', 'Pending')
    /* signed up while canceled: not in, invite still on file */
    expect((await (await pending.get('/api/workspaces')).json()).workspaces).toEqual([])
    let ws = await (await owner.get(`/api/workspaces/${workspaceId}`)).json()
    expect(ws.invites.map((i: { email: string }) => i.email)).toEqual(['pending@test.dev'])

    /* the owner subscribes again — a new subscription id */
    const res = await subscriptionEvent('evt_3', 'customer.subscription.created', t0 + 20, {
      workspaceId,
      status: 'active',
      seats: 3,
      periodEnd: t0 + 60 * 86_400,
      subId: 'sub_test_2',
    })
    expect(res.status).toBe(200)
    ws = await (await owner.get(`/api/workspaces/${workspaceId}`)).json()
    expect(ws.status).toBe('active')
    expect(ws.invites).toEqual([])
    expect(ws.members.map((m: { email: string }) => m.email)).toContain('pending@test.dev')
    expect((await (await pending.get('/api/workspaces')).json()).workspaces).toHaveLength(1)
  })

  it('a delayed event for the subscription the workspace left cannot displace the new one', async () => {
    /* sub_test was cancelled at t0+10 and replaced by sub_test_2 at t0+20;
       this is its cancellation arriving again, late, out of order */
    const res = await subscriptionEvent('evt_old_late', 'customer.subscription.deleted', t0 + 15, {
      workspaceId,
      status: 'canceled',
    })
    expect(res.status).toBe(200)
    const ws = await (await owner.get(`/api/workspaces/${workspaceId}`)).json()
    expect(ws.status).toBe('active')
    expect(ws.active).toBe(true)
    expect(ws.seats).toBe(3)
  })

  it('keeps the billing state in Postgres', async () => {
    expect(await billingRow(workspaceId)).toEqual({
      status: 'active',
      seats: 3,
      seats_bought: 1,
      stripe_customer_id: 'cus_test_1',
      stripe_subscription_id: 'sub_test_2',
    })
    expect(await billingRow(seatCoId)).toMatchObject({ status: 'inactive', seats_bought: 10 })
    expect(
      await server.sql(`select user_id from workspace_members where workspace_id = '${workspaceId}'`),
    ).toHaveLength(3)
  })

  it('an event for an unknown workspace is acknowledged and ignored', async () => {
    const payload = JSON.stringify({
      id: 'evt_test_3',
      object: 'event',
      type: 'customer.subscription.updated',
      data: {
        object: {
          id: 'sub_x',
          object: 'subscription',
          status: 'active',
          customer: 'cus_x',
          metadata: { workspaceId: 'nope' },
          items: { object: 'list', data: [] },
          cancel_at_period_end: false,
        },
      },
    })
    const res = await deliver(payload)
    expect(res.status).toBe(200)
  })
})

describe('a billing change is stored before it is answered', () => {
  const NOT_SAVED = { error: "Couldn't save that change. Try again.", code: 'not_saved' }
  const t0 = Math.floor(Date.now() / 1000)
  let owner: Client

  beforeAll(async () => {
    owner = await new Client(server).signUp('stored-owner@test.dev', 'Owner')
  })

  const workspace = async (name: string): Promise<string> =>
    (await (await owner.post('/api/workspaces', { name })).json()).id
  const summary = async (id: string) => (await owner.get(`/api/workspaces/${id}`)).json()
  const checkout = (id: string, seats: number) =>
    owner.post(`/api/workspaces/${id}/billing/checkout`, { interval: 'month', seats })
  const setSeats = (id: string, seats: number) => owner.put(`/api/workspaces/${id}/billing/seats`, { seats })

  /** A workspace with a live subscription, on Stripe and on file. */
  async function subscribed(name: string, seats: number): Promise<{ id: string; subId: string }> {
    const id = await workspace(name)
    const subId = `sub_${id}`
    stripe.subscriptions.set(subId, { workspaceId: id, status: 'active', quantity: seats })
    const res = await subscriptionEvent(`evt_${id}`, 'customer.subscription.created', t0, {
      workspaceId: id,
      status: 'active',
      seats,
      subId,
    })
    expect(res.status).toBe(200)
    return { id, subId }
  }

  /** Run `work` while Postgres refuses every change to this workspace's row. */
  async function refusingWrites(id: string, work: () => Promise<void>) {
    await server.sql(`alter table workspaces add constraint refuse_billing check (id <> '${id}') not valid`)
    try {
      await work()
    } finally {
      await server.sql('alter table workspaces drop constraint refuse_billing')
    }
  }

  it('a seat change is on Stripe and in the row when it answers', async () => {
    const { id, subId } = await subscribed('Grows', 2)
    const res = await setSeats(id, 6)
    expect(res.status).toBe(200)
    expect(await res.json()).toMatchObject({ seats: 6, seatsBought: 6 })
    expect(await billingRow(id)).toMatchObject({ seats: 6, seats_bought: 6 })
    expect(stripe.subscriptions.get(subId)?.quantity).toBe(6)
  })

  it('a seat change Postgres refuses answers 503, and the row, the page and Stripe keep the old number', async () => {
    /* Stripe bills 5 while the row's choice is still 1: "nothing changed" means the 5 */
    const { id, subId } = await subscribed('Refused seats', 5)
    expect(await billingRow(id)).toMatchObject({ seats: 5, seats_bought: 1 })
    const [row, page] = [await billingRow(id), await summary(id)]

    await refusingWrites(id, async () => {
      const res = await setSeats(id, 9)
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual(NOT_SAVED)
      expect(await billingRow(id)).toEqual(row)
      expect(await summary(id)).toEqual(page)
      expect(stripe.subscriptions.get(subId)?.quantity).toBe(5)
    })

    expect((await setSeats(id, 9)).status).toBe(200)
    expect(await billingRow(id)).toMatchObject({ seats: 9, seats_bought: 9 })
    expect(stripe.subscriptions.get(subId)?.quantity).toBe(9)
  })

  it('a checkout whose customer is not stored answers 503 and opens nothing; the next one reuses it', async () => {
    const id = await workspace('Refused checkout')
    const [row, page] = [await billingRow(id), await summary(id)]
    const [customers, checkouts] = [stripe.customers.length, stripe.checkouts.length]

    await refusingWrites(id, async () => {
      const res = await checkout(id, 4)
      expect(res.status).toBe(503)
      expect(await res.json()).toEqual(NOT_SAVED)
      expect(await billingRow(id)).toEqual(row)
      expect(await summary(id)).toEqual(page)
      expect(stripe.checkouts).toHaveLength(checkouts)
    })

    expect((await checkout(id, 4)).status).toBe(200)
    expect(stripe.customers).toHaveLength(customers + 1)
    const customer = stripe.customers.at(-1)!.id
    expect(await billingRow(id)).toMatchObject({ seats_bought: 4, stripe_customer_id: customer })
    expect(stripe.checkouts.at(-1)).toEqual({ customer, quantity: 4 })
    expect((await summary(id)).billing.portal).toBe(true)
  })

  it('a workspace renamed after a checkout that was not stored can still check out', async () => {
    const id = await workspace('Before')
    await refusingWrites(id, async () => {
      expect((await checkout(id, 1)).status).toBe(503)
    })
    expect((await owner.patch(`/api/workspaces/${id}`, { name: 'After' })).status).toBe(200)
    expect((await checkout(id, 1)).status).toBe(200)
    expect(stripe.customers.at(-1)?.name).toBe('After')
  })

  it('two checkouts at the same moment make one customer', async () => {
    const id = await workspace('Twice')
    const customers = stripe.customers.length
    const release = stripe.hold()
    const both = Promise.all([checkout(id, 2), checkout(id, 2)])
    await expect.poll(() => stripe.held).toBe(2)
    release()
    const answers = await both
    expect(answers.map((res) => res.status)).toEqual([200, 200])
    expect(stripe.customers).toHaveLength(customers + 1)
    expect(await billingRow(id)).toMatchObject({ stripe_customer_id: stripe.customers.at(-1)!.id })
  })

  it('an event whose write fails is not acknowledged, and applies when Stripe sends it again', async () => {
    const id = await workspace('Redelivered')
    const row = await billingRow(id)
    const send = () =>
      subscriptionEvent('evt_again', 'customer.subscription.created', t0, {
        workspaceId: id,
        status: 'active',
        seats: 2,
      })
    await refusingWrites(id, async () => {
      expect((await send()).status).toBe(500)
      expect(await billingRow(id)).toEqual(row)
      expect((await summary(id)).status).toBe('inactive')
    })
    expect((await send()).status).toBe(200)
    expect(await billingRow(id)).toMatchObject({ status: 'active', seats: 2 })
    expect((await summary(id)).status).toBe('active')
  })

  it('goes by what Postgres holds, not by what the server remembers', async () => {
    const id = await workspace('By hand')
    await server.sql(
      `update workspaces set stripe_customer_id = 'cus_by_hand', stripe_subscription_id = 'sub_by_hand',
       status = 'active', billing_event_at = ${t0 + 100} where id = '${id}'`,
    )
    const portal = await owner.post(`/api/workspaces/${id}/billing/portal`)
    expect(await portal.json()).toEqual({ url: 'https://portal.example.test/cus_by_hand' })
    expect((await checkout(id, 1)).status).toBe(409)

    const older = { workspaceId: id, status: 'canceled', subId: 'sub_by_hand' }
    expect((await subscriptionEvent('evt_old', 'customer.subscription.deleted', t0 + 50, older)).status).toBe(200)
    expect(await billingRow(id)).toMatchObject({ status: 'active' })

    stripe.subscriptions.set('sub_by_hand', { workspaceId: id, status: 'active', quantity: 3 })
    expect((await setSeats(id, 5)).status).toBe(200)
    expect(stripe.subscriptions.get('sub_by_hand')?.quantity).toBe(5)

    await server.sql(`update workspaces set billing_event_at = 1 where id = '${id}'`)
    const synced = await owner.post(`/api/workspaces/${id}/billing/sync`)
    expect(await synced.json()).toMatchObject({ status: 'active', plan: 'team', seats: 5 })
  })

  it('a second subscription replaces the first, whose own end then changes nothing', async () => {
    const { id, subId } = await subscribed('Paid twice', 1)
    const second = { workspaceId: id, status: 'active', subId: `${subId}_b` }
    stripe.subscriptions.set(second.subId, { workspaceId: id, status: 'active', quantity: 1 })
    const created = { ...second, seats: 1 }
    expect((await subscriptionEvent('evt_b', 'customer.subscription.created', t0 + 5, created)).status).toBe(200)
    await expect.poll(() => stripe.subscriptions.get(subId)?.status).toBe('canceled')

    /* what Stripe sends once the first is cancelled: newer than the second's own event */
    const ended = { workspaceId: id, status: 'canceled', subId }
    expect((await subscriptionEvent('evt_end', 'customer.subscription.deleted', t0 + 6, ended)).status).toBe(200)
    expect(await billingRow(id)).toMatchObject({ status: 'active', stripe_subscription_id: second.subId })
    expect(stripe.subscriptions.get(second.subId)?.status).toBe('active')
  })
})
