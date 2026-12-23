import type { TestProject } from 'vitest/node'
import { buildFixtures, startBrowserRig } from './browser.ts'
import { ignoredFiles, keptBuild, provideTemplate, removeTemplate, runSetup, sourceKey } from './globalSetup.server.ts'

/* The global setup of the projects whose files drive Chromium (vite.config.ts): the shared
   Chromium and the built fixtures' server, plus the database template the server project gets,
   since some browser files start a server too. Both start side by side, once per run
   (runSetup()); vitest runs the projects' setups one after another, so a later project finds
   them started. The built fixtures are kept between local runs (keptBuild()). */
export async function setup(project: TestProject): Promise<void> {
  const run = runSetup()
  run.rig ??= startBrowserRig(() => keptBuild('fixtures', fixturesKey, buildFixtures))
  const [started] = await Promise.all([run.rig, provideTemplate(project)])
  project.provide(
    'browserRig',
    started && { wsEndpoint: started.wsEndpoint, fixtureOrigin: started.fixtureOrigin, builtDir: started.builtDir },
  )
}

export async function teardown(): Promise<void> {
  const run = runSetup()
  const closing = run.rig
  run.rig = undefined
  await (await closing)?.close()
  await removeTemplate()
}

/* The fixture build is the app's own: every source file of the checkout can change it, since
   Tailwind takes class names from any file git does not ignore. So its key is the whole working
   tree as git sees it, the ignored build output under public/ that the build copies, the VITE_
   variables it reads (tests/fixtures.vite.config.ts reads no .env file), and Node. */
function fixturesKey(): string | undefined {
  try {
    const vite = Object.entries(process.env)
      .filter(([name]) => name.startsWith('VITE_'))
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, value]) => `${name}=${value}`)
    return sourceKey(['.'], [process.version, process.platform, process.arch, ...ignoredFiles(['public']), ...vite])
  } catch {
    return undefined
  }
}
