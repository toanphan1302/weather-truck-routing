import { describe, expect, it } from 'vitest'
import { blend } from './heatRenderer'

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
