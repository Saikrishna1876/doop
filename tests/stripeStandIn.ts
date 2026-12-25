import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'

/**
 * Stripe's API on this machine, for a server started with `STRIPE_API_URL` pointed at it: the calls
 * server/billing.ts makes, answered from the subscriptions a test puts in and the customers made
 * here. A subscription it was not given is a 404, as Stripe answers one it does not know.
 */
export interface StripeStandIn {
  url: string
  subscriptions: Map<string, StandInSubscription>
  customers: { id: string; name: string; email: string }[]
  /** the Checkout Sessions opened, oldest first */
  checkouts: { customer: string; quantity: number }[]
  /** while true, every call is refused the way a declined card is */
  refuses: boolean
  /** Leaves calls unanswered until the function it returns is called; `held` counts them. */
  hold(): () => void
  held: number
  stop(): void
}

interface StandInSubscription {
  workspaceId: string
  status: string
  quantity: number
}

type Answer = [status: number, body: unknown]

const refusal = (status: number, error: Record<string, string>): Answer => [status, { error }]

export async function startStripe(): Promise<StripeStandIn> {
  /* what each idempotency key was first used for: Stripe gives a repeat the first answer, and
     refuses the key once it comes with other details */
  const keys = new Map<string, { form: string; answer: Answer }>()
  let released = Promise.resolve()

  function answer(route: string, form: URLSearchParams): Answer {
    if (stripe.refuses) return refusal(402, { type: 'card_error', message: 'Your card was declined.' })
    const [, kind = '', id = ''] = /^\w+ \/v1\/(\w+)\/?(.*)$/.exec(route) ?? []
    const known = stripe.subscriptions.get(id.replace(/^si_/, ''))
    if (route === 'POST /v1/customers') {
      const customer = {
        id: `cus_${stripe.customers.length + 1}`,
        name: form.get('name') ?? '',
        email: form.get('email') ?? '',
      }
      stripe.customers.push(customer)
      return [200, { object: 'customer', ...customer }]
    }
    if (route === 'POST /v1/checkout/sessions') {
      stripe.checkouts.push({
        customer: form.get('customer') ?? '',
        quantity: Number(form.get('line_items[0][quantity]')),
      })
      return [200, { id: 'cs_1', object: 'checkout.session', url: 'https://checkout.example.test' }]
    }
    if (route === 'POST /v1/billing_portal/sessions')
      return [200, { object: 'billing_portal.session', url: `https://portal.example.test/${form.get('customer')}` }]
    if (!known) return refusal(404, { type: 'invalid_request_error', code: 'resource_missing', message: `No ${id}` })
    if (kind === 'subscription_items') {
      known.quantity = Number(form.get('quantity'))
      return [200, { id, object: 'subscription_item', quantity: known.quantity }]
    }
    if (route.startsWith('DELETE')) known.status = 'canceled'
    return [200, subscriptionObject(id, known)]
  }

  const server = createServer((req, res) => {
    void readForm(req).then(async (form) => {
      stripe.held++
      await released
      stripe.held--
      const key = req.headers['idempotency-key']
      const used = typeof key === 'string' ? keys.get(key) : undefined
      if (used && used.form !== form.toString())
        return send(res, refusal(400, { type: 'idempotency_error', message: 'Keys can only be used once' }))
      const reply = used?.answer ?? answer(`${req.method} ${req.url?.split('?')[0]}`, form)
      if (typeof key === 'string') keys.set(key, { form: form.toString(), answer: reply })
      send(res, reply)
    })
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const stripe: StripeStandIn = {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    subscriptions: new Map(),
    customers: [],
    checkouts: [],
    refuses: false,
    held: 0,
    hold() {
      let release = () => {}
      released = new Promise((resolve) => (release = resolve))
      return release
    },
    stop: () => void server.close(),
  }
  return stripe
}

/** A subscription as Stripe's API and its events carry one. */
export function subscriptionObject(id: string, sub: StandInSubscription & { periodEnd?: number }) {
  const item = {
    id: `si_${id}`,
    object: 'subscription_item',
    quantity: sub.quantity,
    current_period_end: sub.periodEnd,
    price: { id: 'price_month', object: 'price', recurring: { interval: 'month' } },
  }
  return {
    id,
    object: 'subscription',
    status: sub.status,
    customer: 'cus_test_1',
    cancel_at_period_end: false,
    metadata: { workspaceId: sub.workspaceId },
    items: { object: 'list', data: sub.quantity ? [item] : [] },
  }
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let body = ''
  for await (const chunk of req) body += String(chunk)
  return new URLSearchParams(body)
}

function send(res: ServerResponse, [status, body]: Answer) {
  res.writeHead(status, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
}
