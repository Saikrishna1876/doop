import { useCallback } from 'react'
import { navigate } from '../lib/navigate'

/** App re-renders the page on navigation, including Back and Forward.
 * User choices add a history entry. Correcting a stale link replaces it. */
export function useUrlParam<T extends string>(
  name: string,
  { defaultValue, validate }: { defaultValue: T; validate: (value: string | null) => value is T },
) {
  const raw = new URLSearchParams(location.search).get(name)
  const value = validate(raw) ? raw : defaultValue
  const path = location.pathname
  const setValue = useCallback(
    (next: T, options?: { replace?: boolean }) => {
      const url = new URL(location.href)
      // An async action may finish after the person has moved elsewhere.
      if (url.pathname !== path || url.searchParams.get(name) !== raw || next === value) return
      if (next === defaultValue) url.searchParams.delete(name)
      else url.searchParams.set(name, next)
      navigate(url.pathname + url.search + url.hash, options)
    },
    [name, path, raw, value, defaultValue],
  )
  return [value, setValue] as const
}
