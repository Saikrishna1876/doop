import { authClient } from './auth'

/* The sign-in link `bun run local` prints (scripts/local/index.ts): /local/sign-in?token=…&to=/c/…
   The script signs in with the account's password and mints a one-time token from that session, the same
   single-use, two-minute token the desktop hand-off uses (src/lib/desktopAuth.ts). This page redeems it, which
   sets the session cookie for this host, and lands on `to`.

   Only a dev server and a build made with VITE_LOCAL_SIGN_IN=true load this module (src/main.tsx); a production
   build leaves it out. Even where it is loaded, it acts only on a loopback host (localhost, *.localhost, 127.0.0.1,
   ::1): on any other origin the path is an unknown page, so a link there cannot sign someone in to another
   person's account. */
const LOCAL_SIGN_IN_PATH = '/local/sign-in'

export function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    hostname === '::1'
  )
}

/** Where the link lands: a path on this origin, or home. */
export function localSignInTarget(to: string | null): string {
  return to && to.startsWith('/') && !to.startsWith('//') && !to.startsWith('/\\') ? to : '/'
}

/** Redeems the token in a sign-in link before the app first renders, and puts the target in the address bar
 *  in its place. Anywhere else, or on another host, it does nothing. */
export async function redeemLocalSignIn(): Promise<void> {
  if (location.pathname !== LOCAL_SIGN_IN_PATH || !isLoopbackHost(location.hostname)) return
  const query = new URLSearchParams(location.search)
  const token = query.get('token')
  /* a used or expired token lands signed out, on the sign-in form */
  if (token) await authClient.oneTimeToken.verify({ token }).catch(() => undefined)
  history.replaceState(null, '', localSignInTarget(query.get('to')))
}
