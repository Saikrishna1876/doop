import { runSetup, sweepChromiums } from './globalSetup.server.ts'

/* The global setup of the unit files that launch their own Chromium (chrome-unit in
   vite.config.ts): no template and no shared browser, only the sweep of the Chromiums killed runs
   left (tests/leftovers.ts), which a run of the other unit projects skips. */
export function setup(): void {
  sweepChromiums()
}

export async function teardown(): Promise<void> {
  await runSetup().chromiumSweep
}
