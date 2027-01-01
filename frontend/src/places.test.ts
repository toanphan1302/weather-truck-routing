import { afterEach, expect, it, vi } from 'vitest'
import { type Ends, emptyEnd, nearestTown } from './places'

const town = (name: string, state: string, countrycode = 'US') => ({
  geometry: { coordinates: [-106.5, 31.8] },
  properties: { type: 'city', name, state, countrycode },
})
const ends = (origin: string, destination: string): Ends => ({
  origin: { text: origin, place: null },
  destination: { text: destination, place: null },
})
const denver = { name: 'Denver, Colorado', lat: 39.739, lon: -104.985 }

afterEach(() => vi.unstubAllGlobals())

it.each([
  ['fills From first', ends('', ''), 'origin'],
  ['then To', ends('Omaha, Nebraska', ''), 'destination'],
  ['fills From when only To is known', ends('', 'Omaha, Nebraska'), 'origin'],
  ['asks when both are filled', ends('Omaha, Nebraska', 'Reno, Nevada'), null],
  ['asks when the trip already starts there', ends('Denver, Colorado', ''), null],
  ['asks when the trip already ends there', ends('', 'Denver, Colorado'), null],
  ['keeps an address that was typed but not chosen yet', ends('12 Main St', ''), 'destination'],
])('a place from the map %s', (_, filled, expected) => {
  expect(emptyEnd(filled, denver)).toBe(expected)
})

it('takes the closest US town, also when a foreign one is closer', async () => {
  const features = [town('Juárez', 'Chihuahua', 'MX'), town('El Paso', 'Texas')]
  const ask = vi.fn(async (_url: string) => Response.json({ features }))
  vi.stubGlobal('fetch', ask)
  const place = await nearestTown(31.76, -106.49, new AbortController().signal)
  expect(place).toEqual({ name: 'El Paso, Texas', lat: 31.8, lon: -106.5 })
  expect(ask.mock.calls[0][0]).toContain('lat=31.7600&lon=-106.4900')
})

it('finds no town at sea, and reports a service that is down', async () => {
  const { signal } = new AbortController()
  vi.stubGlobal('fetch', async () => Response.json({ features: [] }))
  expect(await nearestTown(28, -90, signal)).toBeNull()
  vi.stubGlobal('fetch', async () => new Response('', { status: 503 }))
  await expect(nearestTown(28, -90, signal)).rejects.toThrow('503')
})
