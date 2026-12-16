import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanUpLeftovers, listProcesses, parseProcessList, planCleanup, type RunningProcess } from './leftovers.ts'

const NOW = Date.parse('2026-11-30T12:00:00Z')
const MINUTE = 60_000
const PROFILE = 'puppeteer_dev_chrome_profile-AbC123'
const TEMP = 'C:\\Users\\Some One\\AppData\\Local\\Temp'

function browser(pid: number, ppid: number, profile = PROFILE): RunningProcess {
  return {
    pid,
    ppid,
    launcher: false,
    commandLine: `chrome.exe --headless=new --no-first-run "--user-data-dir=${TEMP}\\${profile}" about:blank`,
  }
}

function renderer(pid: number, ppid: number, profile = PROFILE): RunningProcess {
  return { pid, ppid, launcher: false, commandLine: `chrome.exe --type=renderer "--user-data-dir=${TEMP}\\${profile}"` }
}

const node = (pid: number): RunningProcess => ({ pid, ppid: 1, launcher: true, commandLine: '' })
/** pid 1, a user's systemd, a container's tini: whatever takes an orphan in */
const other = (pid: number): RunningProcess => ({ pid, ppid: 0, launcher: false, commandLine: '' })

describe('planCleanup', () => {
  it('ends a headless test Chromium whose parent is gone, and only the browser process', () => {
    const { end } = planCleanup([browser(10, 999), renderer(11, 10)], [], NOW)
    expect(end).toEqual([10])
  })

  it('ends one whose launcher died and something else took it in (Linux, macOS)', () => {
    const processes = [other(1), other(800), browser(10, 1), browser(20, 800)]
    expect(planCleanup(processes, [], NOW).end).toEqual([10, 20])
  })

  it('leaves a Chromium whose node parent lives: a running test run or app', () => {
    const { end } = planCleanup([node(5), browser(10, 5), renderer(11, 10)], [], NOW)
    expect(end).toEqual([])
  })

  it('leaves a Chromium that is not headless or not on a puppeteer profile', () => {
    const windowed = {
      pid: 10,
      ppid: 999,
      launcher: false,
      commandLine: `chrome.exe "--user-data-dir=${TEMP}\\${PROFILE}"`,
    }
    const ownProfile = {
      pid: 12,
      ppid: 999,
      launcher: false,
      commandLine: 'chrome.exe --headless --user-data-dir=C:\\me\\Chrome',
    }
    expect(planCleanup([windowed, ownProfile], [], NOW).end).toEqual([])
  })

  it('deletes doop-test folders past three hours and keeps younger ones', () => {
    const folders = [
      { name: 'doop-test-old', modifiedMs: NOW - 181 * MINUTE },
      { name: 'doop-test-template-old', modifiedMs: NOW - 5 * 60 * MINUTE },
      { name: 'doop-test-live', modifiedMs: NOW - 170 * MINUTE },
    ]
    expect(planCleanup([], folders, NOW).remove).toEqual(['doop-test-old', 'doop-test-template-old'])
  })

  it('deletes a puppeteer profile no process names once it is ten minutes old', () => {
    const folders = [
      { name: 'puppeteer_dev_chrome_profile-old', modifiedMs: NOW - 11 * MINUTE },
      { name: 'puppeteer_dev_chrome_profile-new', modifiedMs: NOW - 2 * MINUTE },
      { name: PROFILE, modifiedMs: NOW - 600 * MINUTE },
    ]
    const live = [node(5), browser(10, 5), renderer(11, 10)]
    expect(planCleanup(live, folders, NOW).remove).toEqual(['puppeteer_dev_chrome_profile-old'])
  })

  it('deletes the profile of a Chromium it ends, though its renderers still name it', () => {
    const folders = [{ name: PROFILE, modifiedMs: NOW - 600 * MINUTE }]
    const { end, remove } = planCleanup([browser(10, 999), renderer(11, 10)], folders, NOW)
    expect({ end, remove }).toEqual({ end: [10], remove: [PROFILE] })
  })

  it('leaves every other folder alone, however old', () => {
    const folders = [
      { name: 'doop-cli-home-x', modifiedMs: 0 },
      { name: 'my-doop-test-notes', modifiedMs: 0 },
      { name: 'puppeteer_dev_chrome_profile-', modifiedMs: 0 },
    ]
    expect(planCleanup([], folders, NOW).remove).toEqual([])
  })
})

describe('parseProcessList', () => {
  it('reads pid, parent and command line, and keeps only puppeteer command lines', () => {
    const output = [
      '4 0 System',
      `120 44 chrome.exe --headless "--user-data-dir=${TEMP}\\${PROFILE}"`,
      '  77     4 /usr/bin/node server.js',
      '',
    ].join('\r\n')
    expect(parseProcessList(output)).toEqual([
      { pid: 4, ppid: 0, launcher: false, commandLine: '' },
      {
        pid: 120,
        ppid: 44,
        launcher: false,
        commandLine: `chrome.exe --headless "--user-data-dir=${TEMP}\\${PROFILE}"`,
      },
      { pid: 77, ppid: 4, launcher: true, commandLine: '' },
    ])
  })

  it('knows node and bun by their program, on Windows by the process name', () => {
    const output = [
      '    1     0 /sbin/init splash',
      ' 2100     1 /usr/lib/systemd/systemd --user',
      ' 2150     1 tini -s -- node',
      ' 2200  2100 node --watch server/index.ts',
      ' 2300  2100 /home/me/.bun/bin/bun x vitest',
      '5000 4 node.exe',
      '5100 4 Node.EXE',
      '5200 4 System Idle Process',
    ]
    expect(parseProcessList(output.join('\n')).map(({ pid, launcher }) => [pid, launcher])).toEqual([
      [1, false],
      [2100, false],
      [2150, false],
      [2200, true],
      [2300, true],
      [5000, true],
      [5100, true],
      [5200, false],
    ])
  })
})

describe('listProcesses', () => {
  it("lists this machine's processes with their parents, this node process included", async () => {
    const processes = await listProcesses()
    expect(processes).toContainEqual({ pid: process.pid, ppid: process.ppid, launcher: true, commandLine: '' })
  })
})

describe('cleanUpLeftovers', () => {
  let dir: string | undefined
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  it('deletes only the old test folders in the directory it is given', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'leftovers-test-'))
    const make = (name: string, ageMinutes: number) => {
      const folder = path.join(dir!, name)
      mkdirSync(path.join(folder, 'pglite'), { recursive: true })
      const at = new Date(Date.now() - ageMinutes * MINUTE)
      utimesSync(folder, at, at)
      return folder
    }
    const old = make('doop-test-killed', 4 * 60)
    const live = make('doop-test-running', 5)
    const profile = make('puppeteer_dev_chrome_profile-zzzzzz', 60)
    const unrelated = make('something-else', 24 * 60)

    const { ended, removed } = await cleanUpLeftovers(dir, async () => [])

    expect({ ended, removed }).toEqual({ ended: 0, removed: 2 })
    expect([old, live, profile, unrelated].map(existsSync)).toEqual([false, true, false, true])
  })
})
