import { createElement, useEffect, useState, type ReactElement } from 'react'
import { api } from '../lib/api'
import { useMe } from '../lib/me'
import { OnboardingSurvey } from '../components/OnboardingSurvey'
import type { OnboardingAnswers } from '../../shared/onboarding'

/**
 * The onboarding questionnaire, asked once per account on whichever page
 * the person lands on first: sign-up opens their first canvas, a return
 * visit opens Home, so both mount this. Returns the modal to render while
 * the account has no answers on record, null otherwise. A "view as" session
 * is read-only and the admin is not the person to ask.
 *
 * `pending` is true while it is not yet known whether the modal will show
 * (the account or its answers still loading), so another prompt can wait
 * for it instead of opening and then being covered. A signed-out visitor
 * is never asked, so nothing is pending for them.
 */
export function useOnboardingAsk(userId: string | undefined): { survey: ReactElement | null; pending: boolean } {
  const me = useMe(userId)
  const [state, setState] = useState<'unknown' | 'asking' | 'done'>('unknown')
  const ask = !!me && !me.impersonating
  useEffect(() => {
    if (!ask) return
    let live = true
    api
      .onboarding()
      .then(({ profile }) => live && setState(profile ? 'done' : 'asking'))
      .catch((error: unknown) => {
        console.error(error)
        /* not asked this visit: settle, so nothing waits on it forever */
        if (live) setState('done')
      })
    return () => {
      live = false
    }
  }, [ask])

  async function finish(answers: OnboardingAnswers) {
    await api.saveOnboarding(answers)
    setState('done')
  }

  return {
    survey:
      ask && state === 'asking'
        ? createElement(OnboardingSurvey, { onDone: finish, onDismiss: () => setState('done') })
        : null,
    pending: !!userId && (!me || (ask && state === 'unknown')),
  }
}
