declare module 'postcss/lib/tokenize' {
  import type { Input } from 'postcss'

  /** `[type, text, start, end]`: a `comment` token holds the comment with its delimiters, and an
   *  unclosed one (under `ignoreErrors`) runs to the end of the input. */
  type Token = [type: string, text: string, start?: number, end?: number]

  interface Tokenizer {
    /** The next token, or undefined at the end of the input. */
    nextToken(): Token | undefined
    endOfFile(): boolean
  }

  /** postcss's own tokenizer, which its package exports but types nowhere: the same reading of
   *  strings, escapes, unquoted url()s and comments its parser uses. */
  export default function tokenizer(input: Input, options?: { ignoreErrors?: boolean }): Tokenizer
}
