// @vitest-environment happy-dom
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { AppIcon } from '../src/components/ui/brand-mark'

it('renders an integration image at the requested size and keeps a flat white tile visible', () => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<AppIcon brand={{ tile: '#fff', src: '/sample.svg' }} size={24} flat />)
  const image = host.querySelector('img')!
  expect(image.getAttribute('src')).toBe('/sample.svg')
  expect([image.width, image.height]).toEqual([24, 24])
  expect(image.alt).toBe('')
  expect(image.parentElement!.style.boxShadow).toContain('var(--line)')
})

it('keeps the built-in glyph and shadow in a normal tile', () => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<AppIcon brand="openai" />)
  expect(host.querySelector('svg path')).not.toBeNull()
  expect(host.querySelector('span')!.style.boxShadow).toContain('rgba')
})
