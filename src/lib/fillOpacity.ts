// Split CSSOM function arguments without breaking rgb(), var() or relative colors.
export function splitCss(value: string, separator = ',') {
  const parts: string[] = []
  let quote = ''
  let depth = 0,
    start = 0
  for (let i = 0; i < value.length; i++) {
    const c = value[i]!
    if (c === '\\') {
      i++
      continue
    }
    if (quote) {
      if (c === quote) quote = ''
      continue
    }
    if (c === '"' || c === "'") quote = c
    if (value[i] === '(') depth++
    if (value[i] === ')') depth--
    if (depth === 0 && value[i] === separator) {
      parts.push(value.slice(start, i).trim())
      start = i + 1
    }
  }
  return [...parts, value.slice(start).trim()]
}

// Fade one CSS image against transparent. The transparent gradient has no
// intrinsic size, so the real image still determines cover, contain and tile.
const clear = 'linear-gradient(transparent, transparent)'
const computedClear = 'linear-gradient(rgba(0, 0, 0, 0), rgba(0, 0, 0, 0))'
const fade = '-webkit-cross-fade('

export function withOpacity(image: string, opacity = 1) {
  return opacity === 1 ? image : `${fade}${clear}, ${image}, ${opacity})`
}

// Recognize just our wrapper in either inline or computed CSS. A user-authored
// blend of two pictures belongs to the unsupported layer path.
export function unwrapOpacity(image: string) {
  if (image.startsWith(fade) && image.endsWith(')')) {
    const parts = splitCss(image.slice(fade.length, -1))
    const [first, second, amount] = parts
    if (
      parts.length === 3 &&
      (first === clear || first === computedClear) &&
      second &&
      amount &&
      /^[\d.]+$/.test(amount)
    ) {
      const opacity = Number(amount)
      if (opacity >= 0 && opacity <= 1) return { image: second, opacity }
    }
  }
  return { image, opacity: 1 }
}
