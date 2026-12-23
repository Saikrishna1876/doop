---
name: local-app
description: Get the doop app running locally for the user to try a change in their own Chrome, seeded and signed in, several apps side by side (a branch next to main, dev or production build). Use when asked to "spin up the app", "prepare the app so I can test", "run it locally for me", "let me try this change", "compare with main", or before handing over a change that needs a manual look.
---

# Local app

`bun run local` starts a copy of the checkout you run it in, seeds it, signs the user in to their default browser
(Chrome) and lands them on the seeded canvas. Each app has its own name, port and database, so apps never clash
with each other or with the user's own `bun run dev` on 4300/4400. The full behaviour is in
the comment at the top of `scripts/local/index.ts`.

## Hand over an app

1. In the checkout to try (a worktree with its own `node_modules`), run:

   ```bash
   bun run local up            # dev mode, named after the branch, seeded, signed in, opened in Chrome
   ```

   Pass options only when the check needs them:
   - `--prod`: a production build, for anything about performance. Dev-mode React is much slower.
   - `--seed <file.ts>`: a particular setup (locked frames, many pages, comments…). Copy
     `scripts/local/seeds/small.ts` into your scratchpad, change it, and pass its path. `--seed none` gives an
     empty account.
   - `--user <email>` (repeatable): other accounts; the first one is signed in. The password is always
     `password12345`; the default account is `dev@doop.test`.
   - `--onboarding`: keep the first-run questionnaire, for a check of onboarding itself.
   - `--no-sign-in`: leave the browser signed out, for a check of signing in.
   - `--fresh`: a new database, seeded again (restarts a running app).
   - `[name]`: a second app from the same checkout (`bun run local up clean --seed none`).

2. To compare with main, start an app from a `main` worktree as well, in its own name:

   ```bash
   git worktree add --detach ../doop-main origin/main && cd ../doop-main && bun install
   bun run local up main --prod     # match the branch's mode
   ```

3. Tell the user, in plain words: the URL of each app, which account is signed in, and what to try. The link
   the script opens is good once and for two minutes. If the user needs a new one, or another account, run
   `bun run local sign-in [name] [--user <email>]`.

## Rules

- Do not use `--no-open` when the user should get the app: the point is that it is open and signed in. Use it
  only when you check the app yourself (the script then prints the link).
- Leave the apps running when you hand over; the user stops them. `bun run local status` lists them,
  `bun run local down <name>` (or `--all`) stops them and keeps their data, `--delete` drops it too.
- If `up` fails, the app's `server.log` and `web.log` are in `~/.doop-local/<name>/`.
