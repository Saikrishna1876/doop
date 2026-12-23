import { makeExactValidator } from 'envalid'

/** An absolute http(s) URL with any trailing slash removed, so call sites
 *  can append paths without producing `//`. */
export const origin = makeExactValidator<string>((input) => {
  let parsed: URL
  try {
    parsed = new URL(input)
  } catch {
    throw new TypeError(`Invalid URL: "${input}"`)
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TypeError(`Invalid URL (expected http or https): "${input}"`)
  }
  return input.replace(/\/+$/, '')
})
