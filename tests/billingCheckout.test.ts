import { expect, it, vi } from 'vitest'
import { createCheckout } from '../server/billing.ts'

const create = vi.hoisted(() => vi.fn(async () => ({ url: 'https://checkout.example.test' })))
vi.mock('../server/env.ts', () => ({
  env: {
    STRIPE_SECRET_KEY: 'test',
    STRIPE_PRICE_TEAM_MONTHLY: 'price_month',
    BETTER_AUTH_URL: 'https://app.example.test',
  },
}))
vi.mock('stripe', () => ({
  default: class {
    checkout = { sessions: { create } }
  },
}))

it('collects invoice details and saves the address and name on the workspace customer', async () => {
  const workspace = { id: 'ws', name: 'Team', stripeCustomerId: 'cus_team', stripeSubscriptionId: null }
  await createCheckout(workspace, 'month', 3)
  expect(create).toHaveBeenCalledWith(
    expect.objectContaining({
      customer: 'cus_team',
      billing_address_collection: 'required',
      tax_id_collection: { enabled: true },
      customer_update: { address: 'auto', name: 'auto' },
    }),
  )
})
