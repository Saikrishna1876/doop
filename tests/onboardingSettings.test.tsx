// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AccountSettings } from '../src/components/AccountSettings'
import type { OnboardingProfile } from '../shared/onboarding'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const mocks = vi.hoisted(() => ({
  onboarding: vi.fn<() => Promise<{ profile: OnboardingProfile | null }>>(),
  saveOnboarding: vi.fn<() => Promise<{ profile: OnboardingProfile }>>(),
  useMe: vi.fn(),
}))
vi.mock('../src/lib/auth', () => ({
  authClient: { useSession: () => ({ data: { user: { id: 'alice', name: 'Alice', email: 'alice@example.test' } } }) },
}))
vi.mock('../src/lib/me', () => ({ useMe: mocks.useMe }))
vi.mock('../src/lib/accountPassword', () => ({ accountHasPassword: async () => false }))
vi.mock('../src/lib/api', () => ({
  api: { onboarding: mocks.onboarding, saveOnboarding: mocks.saveOnboarding, notificationSettings: async () => null },
}))
vi.mock('../src/components/DeleteAccount', () => ({ DeleteAccountCard: () => null }))

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  mocks.onboarding.mockReset()
  mocks.saveOnboarding.mockReset()
  mocks.useMe.mockReturnValue({ id: 'alice' })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

const render = () => act(async () => root.render(<AccountSettings />))
const update = () => [...container.querySelectorAll('button')].find((button) => button.textContent === 'Update answers')

it('waits for the saved answers before opening the survey', async () => {
  let resolve!: (value: { profile: OnboardingProfile }) => void
  mocks.onboarding.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done
    }),
  )
  await render()
  expect(update()).toBeUndefined()
  await act(async () => resolve({ profile: { role: 'designer', intent: 'email', completedAt: 1 } }))
  await act(async () => update()!.click())
  expect(document.querySelector('[data-option="designer"]')?.getAttribute('aria-checked')).toBe('true')
})

it('keeps new edits open when an earlier dismissed save completes', async () => {
  const profile = { role: 'designer', intent: 'email', completedAt: 1 } as const
  mocks.onboarding.mockResolvedValue({ profile })
  let resolve!: (value: { profile: OnboardingProfile }) => void
  mocks.saveOnboarding.mockReturnValueOnce(
    new Promise((complete) => {
      resolve = complete
    }),
  )
  await render()
  await act(async () => update()!.click())
  const escape = () =>
    act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
  await escape()
  expect(mocks.saveOnboarding).toHaveBeenCalledOnce()
  await escape()
  expect(document.querySelector('[data-testid="onboarding-survey"]')).toBeNull()
  await act(async () => update()!.click())
  const engineer = document.querySelector<HTMLButtonElement>('[data-option="engineer"]')!
  await act(async () => engineer.click())
  await act(async () => resolve({ profile }))
  expect(engineer.isConnected).toBe(true)
  expect(engineer.getAttribute('aria-checked')).toBe('true')
})

it('does not open a blank questionnaire when loading fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  mocks.onboarding.mockRejectedValueOnce(new Error('offline'))
  await render()
  expect(update()).toBeUndefined()
})

it('keeps the survey out of read-only impersonation sessions', async () => {
  mocks.useMe.mockReturnValue({ id: 'alice', impersonating: { byName: 'Admin' } })
  await render()
  expect(mocks.onboarding).not.toHaveBeenCalled()
  expect(update()).toBeUndefined()
})
