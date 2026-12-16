# CODESTYLE - doop

## Formatting (Oxfmt, `.oxfmtrc.jsonc`)

- No semicolons (`semi: false`).
- Single quotes (`singleQuote: true`).
- Print width 120.
- Trailing commas everywhere (`trailingComma: all`).
- Run `bun run format` to write, `bun run format:check` to verify (CI-gated).

## Linting (oxlint)

- `bun run lint` runs `oxlint --type-aware --deny-warnings .`; a warning fails CI the same as an error. oxlint is
  the only linter: there is no ESLint in the repo. `.oxlintrc.json` carries the whole rule set: oxlint's entire
  `correctness` category at `error` (so an upgrade's new rules apply; the few it turns off say why), the type-aware
  rules through tsgolint, the rest of ESLint and typescript recommended, and the React Compiler / hooks rules for
  `src/`.
- Four rules came over from ESLint, each scoped by an override in `.oxlintrc.json`:
  - `no-undef` on the plain JavaScript no type check sees (`**/*.{js,mjs,cjs}`). It is oxlint's own rule, still in
    its nursery, so no category switches it on. A folder's globals are listed in its override (`scripts/`,
    `ios/scripts/` and `desktop/scripts/` get node's, `public/` and `chrome-extension/` the browser names they
    use); a `/* global X */` comment declares nothing.
  - `eslint-js/no-restricted-syntax` on `server/**/*.ts` bans `process.env` outside `server/env.ts` (and the Gemini
    cloud worker's two files).
  - `eslint-js/no-restricted-syntax` on `src/pages/**`, `src/components/**` and `src/integrations/**` (`.tsx`) is the
    component layer: no raw `<button>` / `<input>` / `<select>` / `<textarea>`, no `role="button"` / `role="link"`
    on a plain element, no arbitrary `text-[…]` / `rounded-[…]`, none of Tailwind's stock `text-xs`…`text-9xl` and
    `rounded` / `rounded-sm`…`rounded-3xl`, no `leading-[…]` / `tracking-[…]`, no `font-bold` / `font-extrabold` /
    `font-black` / `font-[…]`, and no hex colors in `bg-[#…]` / `text-[#…]` / `border-[#…]` (compose
    `src/components/ui`, the named scale and the color tokens instead; `src/components/ui/**` is exempt, and
    nothing else is).
  - `doop/isolated-functions` on `server/`, `shared/` and `cli/` ([below](#isolated-functions)).
- `eslint-js` is `oxlint-plugin-eslint`, the Oxc team's build of ESLint's own rules as an oxlint JS plugin, kept at
  oxlint's version; `no-restricted-syntax` is the one rule used from it, since oxlint has no native one. `doop` and
  `boundaries` are this repo's own JS plugins (`scripts/lint-isolated-functions.mjs`,
  `scripts/lint-import-boundaries.mjs`). None of them loads type information.
- JS plugins are an alpha oxlint API, and `no-undef` a nursery rule: an oxlint upgrade could stop loading a plugin
  or calling a rule, and lint would pass in silence. So each is tested through oxlint itself, with this repo's
  config, over probe files laid out like the repo (`tests/lintHarness.ts`): `tests/portedLintRules.test.ts`
  (`no-undef`, `process.env`, isolated functions), `tests/componentLayerLint.test.ts` and
  `tests/importBoundariesLint.test.ts`. The probes of the rules that came from ESLint (`tests/lintProbes.ts`) are
  the ones ESLint was run on before it was removed, with what it reported, file by file and line by line. An oxlint
  upgrade that turns one of these tests red has changed what lint covers; fix the rule, not the probe.
- A disable comment names the rule as oxlint knows it: `eslint-js/no-restricted-syntax`, `doop/isolated-functions`,
  `no-undef`, `react/exhaustive-deps`. oxlint reads `eslint-disable` and `oxlint-disable` comments alike, and
  reports one that switches nothing off (`reportUnusedDisableDirectives` in `.oxlintrc.json`), a misspelt or
  outdated rule name included.
- `react/set-state-in-effect` and `react/exhaustive-deps` are at `error` for `src/`. Reset state
  from a changed prop during render (the `seen`/`setSeen` pattern), not in an effect; a genuine
  external-system sync may carry a scoped `oxlint-disable-next-line` (or `eslint-disable-next-line`) with a
  reason.
- `typescript/no-floating-promises` is `error` everywhere, `.tsx` tests and `scripts/` included.
  Await, `.catch`, or `void` a promise on purpose; `void fn()` is for callees that already handle
  their own errors.
- `typescript/no-explicit-any` is `error`. The server exchanges broad JSON shapes with itself at
  its seams; an `any` there must be a commented `eslint-disable-next-line`, not a habit.
- `no-unused-vars` is `error`, with `_`-prefixed args/vars and rest-sibling destructuring exempted.
- `typescript/no-namespace` allows declarations (`declare global { namespace Express }` is how
  Express request typing is extended in this repo).
- `public/**/*.js` (the embeddable snippet) is treated as plain, unbundled, ES5-flavoured browser
  JS on purpose - it ships as-is to run wherever the host page runs. It gets a relaxed rule set
  (no-unused-expressions off, unused-vars allows caught errors) rather than the TS-project rules.
- Run `bun run lint` / `bun run lint:fix` (`lint:fix` lets oxlint autofix; review its edits).

## Dead code (knip)

- `bun run knip` (CI's lint job) fails on a file nothing imports, an export nothing outside its own module uses,
  and a dependency that is unused or missing from `package.json`. Delete what it finds. An entry point it cannot
  see (a path in a string) goes in `knip.jsonc`'s `entry`; an export kept although unused gets a `@public` JSDoc
  tag saying why, and anything else kept is listed in `knip.jsonc` with its reason beside it.

## Isolated functions

- A function handed to a browser page (`page.evaluate(fn)`, `evaluateOnNewDocument`, `waitForFunction`, `$eval`) is
  sent as its source text and runs there alone: it may use its arguments and the browser's globals, nothing else
  from its file (no imports, no module constants, no helpers beside it, no variables of the function that calls it).
  What it needs from the server comes in as an argument; a helper is declared inside it.
- Write it at the call, or, when it lives elsewhere, start its doc comment with `@isolated - ` and a reason.
  `doop/isolated-functions` (`scripts/lint-isolated-functions.mjs`, over `server/`, `shared/` and `cli/`) checks
  both, so a stray reference fails lint instead of throwing `… is not defined` in Chromium. It is
  eslint-plugin-unicorn's rule of that name, written out as an oxlint JS plugin with its messages kept: the package
  itself needs ESLint beside it.

## Layer boundaries

`boundaries/layers` (an oxlint JS plugin, `scripts/lint-import-boundaries.mjs`, tested by
`tests/importBoundariesLint.test.ts`) resolves every import and keeps the layers apart:

- `shared/` imports only `shared/` and packages: it runs in the browser and on the server.
- `src/` imports nothing from `server/`.
- `server/` imports nothing from `src/`.

What both sides need goes in `shared/`. `tests/`, `scripts/` and the other folders are not checked.

## React and the store

Every `useStore` selector runs on every store update, a camera step or a peer's cursor among them, and its
component renders whenever the value is new. So:

1. A store read returns a primitive or something the store already holds, never a new array or object (`?? []`,
   `.filter`, `.map`, a literal). Derive the answer inside the selector (FrameView's `selectedIds.includes(id)`,
   `penCursor` in `CanvasDrawing.tsx`) or join it to a string key (LayersPanel's picked keys); an empty fallback is
   a module constant (`NO_THEMES` in `src/lib/frameCompose.ts`).
2. Nothing above a leaf reads state that changes at pointer, camera or stream speed (`viewport`, `cursors`,
   `peerViewports`, `commentDrag`, `snapGuides`). Write the DOM from `useStore.subscribe` (Stage's camera,
   `Rulers`), or size a mark with `--zoom` (`screenPx` in `src/lib/layoutZoom.ts`, `Cursors`).
3. State set on pointermove, wheel or requestAnimationFrame lives in the smallest child that draws it, or in a ref,
   never in Stage, CanvasPage, FrameView or LayersPanel (`PrototypeAnchorPreview`'s drag).
4. A component repeated per item (frame, row, pin) reads only its own item by id and is `memo`'d, and its parent
   passes it stable props (`FrameView`).
5. A closed menu or popover reads the store only inside its open content (`ElementContextMenu`,
   `FrameContextMenu`).
6. A module-level cache of frame HTML or parsed trees is bounded and drops what the canvas no longer shows
   (`shownDocuments` in `src/lib/frameBridge.ts`).

A fix guards against coming back with a render-count test: `tests/renderCounts.ts` counts a component's renders
during a gesture, and the test asserts it stays still.

## Markup attributes

Every `data-doop-*` attribute name comes from `DOOP_ATTR` in `shared/doopAttrs.ts`, with a line on what each
means: write `DOOP_ATTR.locked`, `` `[${DOOP_ATTR.drawing}]` ``, a `new RegExp` built from it, never the name in a
string. A new attribute gets its entry there first. Spelled out on purpose: tests, prose for agents and people,
`public/doop-sync.js` and functions handed to `page.evaluate`, which cannot import.

## Pre-commit (Husky + lint-staged)

- `.husky/pre-commit` runs `bunx lint-staged`.
- `*.{ts,tsx,js}` -> `oxlint --type-aware`, then `oxfmt`.
- `*.{json,css,md,html}` -> `oxfmt`.

## Commits

- Conventional commits, enforced by commitlint (`commitlint.config.js`,
  `@commitlint/config-conventional`).
- PRs land on `main` as a squash merge, so CI lints the **PR title**, not individual commit
  messages - see `.github/workflows/ci.yml`'s `commit-message` job.

## TypeScript

- `strict: true`, `noEmit: true` (type-check only; Vite and Node's type stripping handle the rest).
  `erasableSyntaxOnly` and `verbatimModuleSyntax` are on: Node strips server types at runtime, so no
  parameter properties or enums, and type-only imports use `import type`.
  `bun run typecheck` runs the native TypeScript 7 compiler through `bun check`.
  It rejects `baseUrl` - keep path mapping in `paths` only. Storybook uses the TypeScript 6 JavaScript
  compiler API installed under `typescript` to read component props for Controls and Docs.
- `noUncheckedIndexedAccess`: indexing an array, record, or regex match group yields
  `T | undefined`. Destructure with a default, guard with `if (!x) return`, or `?? ''` for capture
  groups; reserve `!` for indexes that are provably in range (a modulo, a checked length).
- `noFallthroughCasesInSwitch` and `noImplicitOverride` are on.
- Path alias `@/*` -> `./src/*`.
