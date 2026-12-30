import { describe, expect, it } from 'vitest'
import type { Heat } from './api'
import { blend, valuesAt } from './heatRenderer'
import type { Layer } from './risk'

describe('blend', () => {
  const quarters = [0.25, 0.25, 0.25, 0.25]

  it('averages the four cells by weight', () => {
    expect(blend([1, 3], [0, 0, 0, 1], quarters, 0)).toBe(1.5)
  })

  it('ignores cells outside the corridor', () => {
    expect(blend([2], [0, -1, -1, -1], [0.1, 0.3, 0.3, 0.3], 0)).toBeCloseTo(2)
  })

  it('leaves a gap where most of the forecast is missing', () => {
    expect(blend([2, NaN], [0, 1, 1, 1], quarters, 0)).toBeNaN()
    expect(blend([2, NaN], [0, 1, -1, -1], [0.1, 0.2, 0.3, 0.4], 0)).toBeNaN()
    expect(blend([NaN], [0, 0, 0, 0], quarters, 0)).toBeNaN()
  })

  it('fills a small part that is missing from the cells around it', () => {
    expect(blend([2, NaN], [0, 0, 0, 1], quarters, 0)).toBe(2)
  })
})

describe('valuesAt', () => {
  const heat: Heat = {
    first_hour: 7200,
    missing_cells: 0,
    layers: {
      wind: [[25], [35], [null]],
      rain: [[0.25], [0], [0]],
      snow: [[1], [0], [0]],
      risk: [[2], [0], [4]],
    },
  }
  const at = (layer: Layer, hours: number) => valuesAt(heat, layer, 7200 + hours * 3600)[0]

  it('moves the wind smoothly between two hours', () => {
    expect(at('wind', 0)).toBe(1)
    expect(at('wind', 0.5)).toBe(1.5)
    expect(at('wind', 1)).toBe(2)
  })

  it('holds rain, snow and risk for the whole hour, like a checkpoint does', () => {
    expect(at('rain', 0.9)).toBe(2)
    expect(at('snow', 0.9)).toBe(2)
    expect(at('risk', 0.9)).toBe(2.5)
    expect(at('rain', 1)).toBe(0)
  })

  it('is empty when either hour has no wind forecast', () => {
    expect(at('wind', 1.5)).toBeNaN()
  })

  it('holds the first and the last hour', () => {
    expect(at('risk', -5)).toBe(2.5)
    expect(at('risk', 99)).toBe(4.5)
  })
})
