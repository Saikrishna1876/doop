import { describe, expect, it, vi } from 'vitest'
import { releaseNotes, submit } from '../scripts/ios-review.ts'

const release = { version: '0.1.5', build: '14', notes: '• Keep the selected page visible' }
const build = { type: 'builds', id: 'binary', attributes: { processingState: 'VALID', version: '14', expired: false } }
const version = {
  type: 'appStoreVersions',
  id: 'version',
  attributes: { releaseType: 'AFTER_APPROVAL', appVersionState: 'PREPARE_FOR_SUBMISSION' },
}
const draft = { type: 'reviewSubmissions', id: 'review', attributes: { state: 'READY_FOR_REVIEW' } }
const item = {
  type: 'reviewSubmissionItems',
  id: 'item',
  relationships: { appStoreVersion: { data: { id: version.id } } },
}
const pause = async () => {}

function apple(
  options: {
    state?: string
    otherDraft?: boolean
    extraItem?: boolean
    wrongBuild?: boolean
    processing?: string
    locale?: string
    notes?: string
  } = {},
) {
  const writes: object[] = []
  let polls = 0
  const api = vi.fn(async (path: string, method?: string, data?: object) => {
    if (method) writes.push({ path, method, data })
    if (path.startsWith('builds?')) {
      const query = new URLSearchParams(path.split('?')[1])
      expect(query.get('filter[app]')).toBe('6820090720')
      expect(query.get('filter[version]')).toBe(release.build)
      expect(query.get('filter[preReleaseVersion.version]')).toBe(release.version)
      expect(query.get('filter[preReleaseVersion.platform]')).toBe('IOS')
      if (!polls++) return []
      return [
        {
          ...build,
          attributes: {
            ...build.attributes,
            processingState: options.processing ?? (polls === 2 ? 'PROCESSING' : 'VALID'),
          },
        },
      ]
    }
    if (path.startsWith('apps/6820090720/appStoreVersions?'))
      return options.state
        ? [{ ...version, attributes: { ...version.attributes, appVersionState: options.state } }]
        : []
    if (path.startsWith('reviewSubmissions?'))
      return options.otherDraft || options.state === 'READY_FOR_REVIEW' ? [draft] : []
    if (path === 'appStoreVersions' || path === 'appStoreVersions/version') return [version]
    if (path === 'appStoreVersions/version/appStoreVersionLocalizations')
      return [
        {
          type: 'appStoreVersionLocalizations',
          id: 'english',
          attributes: { locale: options.locale ?? 'en-US', whatsNew: options.notes ?? release.notes },
        },
      ]
    if (path === 'appStoreVersionLocalizations/english') return []
    if (path === 'reviewSubmissions') return [draft]
    if (path === 'reviewSubmissionItems') return [item]
    if (path === 'reviewSubmissions/review/items?include=appStoreVersion')
      return options.extraItem ? [item, item] : [item]
    if (path === 'appStoreVersions/version/build') return options.wrongBuild ? [{ ...build, id: 'other' }] : [build]
    if (path === 'reviewSubmissions/review') return [{ ...draft, attributes: { state: 'WAITING_FOR_REVIEW' } }]
    throw new Error(path)
  })
  return { api, writes }
}

describe('iOS public release', () => {
  it('uses only user-facing notes for this version and strips commit links', () => {
    const md = [
      '## [0.1.5](url)',
      '### Bug Fixes',
      '* **ios:** Keep the selected page visible ([abc](url))',
      '### Documentation',
      '* More docs',
      '## 0.1.4',
      '### Features',
      '* Older entry',
    ].join('\n')
    expect(releaseNotes(md, release.version)).toBe(release.notes)
    expect(() => releaseNotes(md, '0.1.6')).toThrow()
    expect(() => releaseNotes(md.replace('Keep', 'x'.repeat(4000)), release.version)).toThrow()
  })
  it('waits for the right build and submits the version with automatic release', async () => {
    const { api, writes } = apple()
    const wait = vi.fn(pause)
    expect(await submit(release, api, wait)).toBe('WAITING_FOR_REVIEW')
    expect(wait).toHaveBeenCalledTimes(2)
    expect(writes).toHaveLength(5)
    expect(writes[0]).toMatchObject({
      path: 'appStoreVersions',
      method: 'POST',
      data: {
        attributes: { releaseType: 'AFTER_APPROVAL', versionString: release.version },
        relationships: { build: { data: { id: build.id } } },
      },
    })
    expect(writes[1]).toMatchObject({ data: { attributes: { whatsNew: release.notes } } })
    expect(writes[4]).toMatchObject({
      path: 'reviewSubmissions/review',
      method: 'PATCH',
      data: { attributes: { submitted: true } },
    })
  })
  it('reuses the matching draft after a partial failure', async () => {
    const { api, writes } = apple({ state: 'READY_FOR_REVIEW' })
    await submit(release, api, pause)
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ path: 'reviewSubmissions/review' })
  })
  it('makes no writes on retry after Apple received the submission', async () => {
    const { api, writes } = apple({ state: 'WAITING_FOR_REVIEW' })
    expect(await submit(release, api, pause)).toBe('WAITING_FOR_REVIEW')
    expect(writes).toEqual([])
  })
  it.each([
    { state: 'REJECTED' },
    { state: 'READY_FOR_REVIEW', notes: 'Other draft notes' },
    { state: 'READY_FOR_REVIEW', locale: 'fr-FR' },
    { state: 'PREPARE_FOR_SUBMISSION', wrongBuild: true },
    { otherDraft: true },
    { processing: 'FAILED' },
    { processing: 'PROCESSING' },
  ])('stops before editing when %o', async (options) => {
    const { api, writes } = apple(options)
    await expect(submit(release, api, pause)).rejects.toThrow()
    expect(writes).toEqual([])
  })
  it.each([{ extraItem: true }, { wrongBuild: true }, { locale: 'fr-FR' }])(
    'cannot submit unexpected contents %o',
    async (options) => {
      const { api, writes } = apple(options)
      await expect(submit(release, api, pause)).rejects.toThrow()
      expect(writes).not.toContainEqual(expect.objectContaining({ path: 'reviewSubmissions/review' }))
    },
  )
})
