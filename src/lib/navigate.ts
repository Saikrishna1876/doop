/** Update the address and notify the same listeners as browser Back and Forward. */
export function navigate(path: string, { replace = false } = {}) {
  if (replace) history.replaceState(history.state, '', path)
  else history.pushState(null, '', path)
  window.dispatchEvent(new PopStateEvent('popstate'))
}
