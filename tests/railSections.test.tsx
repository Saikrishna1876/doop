// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { DashSection } from '../src/components/ui/dash'
import { useRailSections } from '../src/lib/railSections'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  localStorage.clear()
  useRailSections.setState({ folded: [] })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const toggleOf = (label: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent === label) as HTMLButtonElement

function render() {
  act(() =>
    root.render(
      <>
        <DashSection id="workspaces" label="Workspaces">
          <p>Acme</p>
        </DashSection>
        <DashSection id="agents" label="Agents">
          <p>Claude Code</p>
        </DashSection>
      </>,
    ),
  )
}

it('folds a rail group from its caption and opens it again', () => {
  render()
  expect(toggleOf('Workspaces').getAttribute('aria-expanded')).toBe('true')

  act(() => toggleOf('Workspaces').click())
  expect(container.textContent).not.toContain('Acme')
  expect(container.textContent).toContain('Claude Code')
  expect(toggleOf('Workspaces').getAttribute('aria-expanded')).toBe('false')

  act(() => toggleOf('Workspaces').click())
  expect(container.textContent).toContain('Acme')
})

it('remembers the folded groups in this browser', () => {
  render()
  act(() => toggleOf('Agents').click())
  expect(JSON.parse(localStorage.getItem('doop-rail-sections') ?? '[]')).toEqual(['agents'])

  act(() => toggleOf('Agents').click())
  expect(JSON.parse(localStorage.getItem('doop-rail-sections') ?? '[]')).toEqual([])
})

it('starts with the groups folded before the page was reloaded', async () => {
  localStorage.setItem('doop-rail-sections', JSON.stringify(['agents']))
  vi.resetModules()
  const reloaded = await import('../src/lib/railSections')
  expect(reloaded.useRailSections.getState().folded).toEqual(['agents'])
})

it('starts with every group open when what was saved cannot be read', async () => {
  localStorage.setItem('doop-rail-sections', '{"agents":true')
  vi.resetModules()
  const reloaded = await import('../src/lib/railSections')
  expect(reloaded.useRailSections.getState().folded).toEqual([])
})
