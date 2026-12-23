import { describe, expect, it } from 'vitest'
import { fillPatch, readFills, solid, type Background } from '../src/components/fill/stack'

const clear = 'rgba(0, 0, 0, 0)'
const red = 'rgb(255, 0, 0)'
const blue = 'rgb(0, 0, 255)'
const empty: Background = { backgroundColor: clear, inline: {}, image: null }

describe('CSS fill stacks', () => {
  it('round-trips an overlay and promotes the new bottom solid to background-color', () => {
    const info = { ...empty, backgroundImage: `linear-gradient(${red}, ${red})`, backgroundColor: blue }
    const fills = readFills(info)
    expect(fills.map((f) => f.kind)).toEqual(['solid', 'solid'])
    expect(fillPatch(info, fills.reverse())).toEqual({
      'background-color': '#ff0000',
      'background-image': `linear-gradient(${blue}, ${blue})`,
    })
  })
  it('keeps tokens from a mixed shorthand and preserves unsupported layers', () => {
    const info = {
      ...empty,
      backgroundColor: blue,
      backgroundImage: `repeating-linear-gradient(${red}, ${blue}), linear-gradient(${red}, ${blue})`,
      inline: {
        background: 'repeating-linear-gradient(red, blue), var(--surface) linear-gradient(var(--brand), blue)',
      },
    }
    const fills = readFills(info)
    expect(fills.map((f) => f.kind)).toEqual(['other', 'gradient', 'solid'])
    expect(fillPatch(info, [solid({ color: '#123456', alpha: 1, position: 0 }), ...fills])).toMatchObject({
      background: null,
      'background-color': 'var(--surface)',
      'background-image':
        'linear-gradient(#123456, #123456), repeating-linear-gradient(red, blue), linear-gradient(var(--brand), blue)',
    })
  })
  it('moves opacity with the original relative URL and leaves arbitrary cross-fades alone', () => {
    const fade = '-webkit-cross-fade(linear-gradient(transparent, transparent), url("a,b.png"), 0.3)'
    const other = '-webkit-cross-fade(url("x"), url("y"), 0.2)'
    const info = {
      ...empty,
      backgroundImage: fade.replace('a,b.png', 'https://example.com/a,b.png') + ', ' + other,
      inline: { 'background-image': fade + ', ' + other },
    }
    const [image, blend] = readFills(info)
    expect(image).toMatchObject({ kind: 'image', src: 'https://example.com/a,b.png', opacity: 0.3 })
    expect(blend).toMatchObject({ kind: 'other', source: other })
    expect(fillPatch(info, [blend!, image!])).toEqual({ 'background-image': other + ', ' + fade })
    expect(readFills({ ...info, backgroundImage: fade, inline: { 'background-image': 'var(--photo)' } })).toMatchObject(
      [{ kind: 'other', source: 'var(--photo)' }],
    )
  })

  it('moves each entry of a list-valued sizing variable with its image', () => {
    const info = {
      ...empty,
      backgroundImage: 'url("a"), url("b")',
      inline: { 'background-size': 'var(--sizes)' },
      backgroundLayers: { 'background-size': 'cover, contain' },
    }
    const fills = readFills(info)
    expect(fillPatch(info, fills)).toEqual({})
    expect(fillPatch(info, fills.reverse())).toEqual({
      'background-image': 'url("b"), url("a")',
      'background-size': 'contain, cover',
    })
  })

  it('reorders repeated background lists without splitting a quoted data URL or a function', () => {
    const url = 'url("data:image/svg+xml,a),b")'
    const info = {
      ...empty,
      backgroundImage: `${url}, url("b"), url("c")`,
      backgroundLayers: {
        'background-size': 'cover, contain',
        'background-position': 'calc(50% + 1px) 25%, 50% 50%',
        'background-blend-mode': 'normal, multiply',
        'background-clip': 'border-box, text',
      },
    }
    const [a, b, c] = readFills(info)
    expect(a).toMatchObject({ kind: 'image', src: 'data:image/svg+xml,a),b' })
    expect(fillPatch(info, [b!, c!, a!])).toEqual({
      'background-image': `url("b"), url("c"), ${url}`,
      'background-size': 'contain, cover, cover',
      'background-position': '50% 50%, calc(50% + 1px) 25%, calc(50% + 1px) 25%',
      'background-blend-mode': 'multiply, normal, normal',
      'background-clip': 'text, border-box, border-box',
    })
  })
})
