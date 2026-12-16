import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/* src/fonts.css copies each face's file and unicode-range from the @fontsource
   package's own CSS. These read the installed packages, so a version bump that
   renames a file or moves a range fails here instead of shipping a face that
   points at nothing or covers the wrong characters. */

interface Face {
  /** the file, as `<package>/files/<name>.woff2` */
  file: string
  weight: string
  range: string
}

/** the stylesheet of each package that declares the files src/fonts.css uses */
const PACKAGE_CSS: Record<string, string> = {
  '@fontsource-variable/inter': 'wght.css',
  '@fontsource-variable/geist-mono': 'wght.css',
  '@fontsource/hanken-grotesk': '300.css',
}

const normalized = (range: string) => range.replace(/\s+/g, '')

function facesIn(css: string, filePrefix: string): Face[] {
  return [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].flatMap(([, body = '']) => {
    const file = /url\('?(?:\.\/)?([^')]+\.woff2)'?\)/.exec(body)?.[1]
    const range = /unicode-range:([^;]+);/.exec(body)?.[1]
    const weight = /font-weight:([^;]+);/.exec(body)?.[1]?.trim()
    if (!file || !range || !weight) return []
    return [{ file: file.startsWith('@') ? file : `${filePrefix}/${file}`, weight, range: normalized(range) }]
  })
}

const ours = facesIn(readFileSync('src/fonts.css', 'utf8'), '')

describe('the interface fonts', () => {
  it('declares faces from every package it depends on', () => {
    for (const pkg of Object.keys(PACKAGE_CSS)) expect(ours.some((face) => face.file.startsWith(`${pkg}/`))).toBe(true)
  })

  for (const [pkg, sheet] of Object.entries(PACKAGE_CSS)) {
    const theirs = facesIn(readFileSync(`node_modules/${pkg}/${sheet}`, 'utf8'), pkg)
    const declared = ours.filter((face) => face.file.startsWith(`${pkg}/`))

    it(`copies ${pkg}'s files, weights and ranges`, () => {
      for (const face of declared) {
        expect(existsSync(`node_modules/${face.file}`), face.file).toBe(true)
        const match = theirs.find((their) => their.file === face.file)
        expect(match, face.file).toBeDefined()
        expect(face.weight, face.file).toBe(match?.weight)
        expect(face.range, face.file).toBe(match?.range)
      }
    })

    it(`keeps ${pkg}'s order, which picks the face for a shared character`, () => {
      const order = declared.map((face) => theirs.findIndex((their) => their.file === face.file))
      expect(order).toEqual([...order].sort((a, b) => a - b))
    })
  }
})
