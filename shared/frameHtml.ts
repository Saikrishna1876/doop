/**
 * Track which conversion produced a string. These brands cost nothing on the wire.
 * Existing rows and legacy APIs accept plain strings. New source edits require
 * SourceHtml, including when expansion and composition produced identical bytes.
 */
declare const stage: unique symbol
type Html<Stage extends string> = string & { readonly [stage]: Stage }

/** Frame at rest. Legacy regions can still contain expanded instances. */
export type SourceHtml = Html<'source'>
/** Instances resolved, including placeholders for missing definitions. */
export type ExpandedHtml = Html<'expanded'>
/** Display document with shared styles and resources. */
export type ComposedHtml = Html<'composed'>
