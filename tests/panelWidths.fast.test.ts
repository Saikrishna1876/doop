import { describe, expect, it } from 'vitest'
import { AGENTS_MIN, LAYERS_MIN, fitPanelWidths } from '../src/lib/panelWidths'

/* the chrome left at 1000px with the Inspector open: tool rail, islands, gaps */
const reserved = 82 + 326

describe('fitPanelWidths', () => {
  it('keeps both open panels and the fixed chrome inside the window', () => {
    const fit = fitPanelWidths({
      saved: { layers: 350, agents: 350 },
      viewport: 1000,
      reserved,
      layersOpen: true,
      agentsOpen: true,
    })
    expect(fit.layers + fit.agents).toBeLessThanOrEqual(1000 - reserved)
    expect(fit.layers).toBeGreaterThanOrEqual(LAYERS_MIN)
    expect(fit.agents).toBeGreaterThanOrEqual(AGENTS_MIN)
  })

  it('stops each resize handle where it would meet the other panel', () => {
    const fit = fitPanelWidths({
      saved: { layers: 260, agents: 320 },
      viewport: 1000,
      reserved,
      layersOpen: true,
      agentsOpen: true,
    })
    expect(fit.layersMax).toBe(1000 - reserved - fit.agents)
    expect(fit.agentsMax).toBe(1000 - reserved - fit.layers)
  })

  it('leaves saved widths alone when they fit', () => {
    expect(
      fitPanelWidths({
        saved: { layers: 300, agents: 320 },
        viewport: 1600,
        reserved,
        layersOpen: true,
        agentsOpen: true,
      }),
    ).toMatchObject({ layers: 300, agents: 320 })
  })

  it('lets a lone panel use the room a closed one would take', () => {
    const fit = fitPanelWidths({
      saved: { layers: 350, agents: 350 },
      viewport: 1000,
      reserved,
      layersOpen: true,
      agentsOpen: false,
    })
    expect(fit.layers).toBe(350)
    expect(fit.layersMax).toBe(350)
  })

  it('reaches the advertised maximum without moving the other panel', () => {
    const base = { viewport: 1000, reserved: 408, layersOpen: true, agentsOpen: true }
    const squeezed = fitPanelWidths({ ...base, saved: { layers: 350, agents: 350 } })
    expect(squeezed).toMatchObject({ layers: 286, agents: 306, layersMax: 286 })
    /* the page saves the resized panel with the other at its fitted width */
    const resized = fitPanelWidths({ ...base, saved: { layers: squeezed.layersMax, agents: squeezed.agents } })
    expect(resized).toMatchObject({ layers: 286, agents: 306 })
  })

  it('leaves positive canvas room at 640px for each lone panel and restores saved widths at wide', () => {
    const saved = { layers: 360, agents: 380 }
    const snapshot = { ...saved }

    // 640px floating with only Layers open (fixed left 70 + right 64 = 134)
    const narrowLayers = fitPanelWidths({
      saved,
      viewport: 640,
      reserved: 134,
      layersOpen: true,
      agentsOpen: false,
    })
    expect(narrowLayers.layers).toBeGreaterThanOrEqual(LAYERS_MIN)
    expect(640 - (14 + narrowLayers.layers + 12 + 40 + 16) - 64).toBeGreaterThan(200)

    // 640px floating with only Agents open (fixed left 70 + right 74 = 144)
    const narrowAgents = fitPanelWidths({
      saved,
      viewport: 640,
      reserved: 144,
      layersOpen: false,
      agentsOpen: true,
    })
    expect(narrowAgents.agents).toBeGreaterThanOrEqual(AGENTS_MIN)
    expect(640 - 70 - (14 + narrowAgents.agents + 10 + 40 + 10)).toBeGreaterThan(200)

    // Saved wide widths were never mutated and restore cleanly when returning to 1440px
    expect(saved).toEqual(snapshot)
    expect(
      fitPanelWidths({
        saved,
        viewport: 1440,
        reserved: 408,
        layersOpen: true,
        agentsOpen: true,
      }),
    ).toMatchObject({ layers: 360, agents: 380 })
  })
})
