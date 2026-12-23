// @vitest-environment happy-dom
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import { expect, it } from 'vitest'
import { IntegrationCard } from '../src/integrations/ui'

it('keeps the full detail and note available when a provider card truncates long text', () => {
  const host = document.createElement('div')
  const detail = 'Connected to the main product design workspace'
  const note = 'Last synced by the customer support team'
  const root = createRoot(host)
  flushSync(() =>
    root.render(
      <IntegrationCard
        tile={<img src="/sample.svg" alt="" />}
        name="Sample"
        detail={detail}
        connected
        footnote={note}
        actions={<button>Manage</button>}
      >
        A description that could wrap across several lines in a narrow card.
      </IntegrationCard>,
    ),
  )
  expect(Array.from(host.querySelectorAll('[title]'), (el) => el.getAttribute('title'))).toEqual([detail, note])
  expect(host.querySelector('img')?.getAttribute('src')).toBe('/sample.svg')
  expect(host.querySelector('button')?.textContent).toBe('Manage')
  root.unmount()
})
