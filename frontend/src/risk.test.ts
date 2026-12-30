import { expect, it } from 'vitest'
import { bandPosition, LAYERS, type Layer } from './risk'

it.each(['wind', 'rain', 'snow'] as Layer[])('starts a new %s band at every limit', (layer) => {
  LAYERS[layer].limits.forEach((limit, i) => {
    expect(bandPosition(layer, limit)).toBe(i + 1)
    expect(Math.floor(bandPosition(layer, limit - 0.001))).toBe(i)
  })
  expect(bandPosition(layer, 0)).toBe(0)
  expect(bandPosition(layer, 1000)).toBe(5)
})

it('puts a risk level in the middle of its own band', () => {
  const positions = [0, 1, 2, 3, 4].map((level) => bandPosition('risk', level))
  expect(positions).toEqual([0.5, 1.5, 2.5, 3.5, 4.5])
})
