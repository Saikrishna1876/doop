import { nanoid } from 'nanoid'
import { useStore } from './store'
import { t } from './i18n'

const TOKEN_KEY = 'doop:clipboard-token'
let latest = ''
let pending: { token: string; done: Promise<boolean> } | undefined

/** A native paste can arrive before the copy has finished reading its stylesheet. */
export function pendingCanvasCopy(token: string): Promise<boolean> | undefined {
  return pending?.token === token ? pending.done : undefined
}

/** Replace the saved selection only after the system clipboard accepts the write.
 *  `onWritten` runs once the copy has landed (a cut removes the original
 *  there), never when the clipboard refused it, so a failed cut loses nothing. */
export function writeCanvasClipboard(
  copy: () => boolean | void,
  data?: DataTransfer,
  onWritten?: (token: string) => void,
  prepare?: () => Promise<void> | undefined,
): boolean {
  const token = `doop:clipboard:${nanoid()}`
  latest = token
  const failed = () => {
    useStore.getState().pushNotice(t('stage.copyClipboardFailed'))
  }
  const commit = () => {
    if (latest !== token) return false
    if (copy() === false) {
      if (!data) failed()
      return false
    }
    localStorage.setItem(TOKEN_KEY, token)
    onWritten?.(token)
    return true
  }
  try {
    if (!data && !navigator.clipboard) {
      failed()
      return false
    }
    const write = data ? data.setData('text/plain', token) : navigator.clipboard.writeText(token)
    const ready = prepare?.()
    if (!write && !ready) return commit()
    const done = Promise.all([write, ready])
      .then(commit)
      .catch(() => {
        failed()
        return false
      })
      .finally(() => {
        if (pending?.token === token) pending = undefined
      })
    pending = { token, done }
    return true
  } catch {
    failed()
    return false
  }
}

export function isCanvasClipboard(data: DataTransfer | null): boolean {
  const token = localStorage.getItem(TOKEN_KEY)
  return !!token && data?.getData('text/plain') === token
}
