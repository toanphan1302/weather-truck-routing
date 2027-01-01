import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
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

it('finds no town at sea', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ features: [] }))
  expect(await nearestTown(28, -90, new AbortController().signal)).toBeNull()
})

describe('when Photon does not answer', () => {
  const { signal } = new AbortController()
  const ogallala = { name: 'Ogallala, Nebraska', lat: 41.128, lon: -101.72 }
  let places: typeof import('./places')
  let asked: string[]
  let photon: (init: RequestInit) => Promise<Response>
  let backup: () => Response

  beforeEach(async () => {
    vi.resetModules() // the module remembers that Photon is down
    places = await import('./places')
    asked = []
    photon = async () => new Response('', { status: 503 })
    backup = () => Response.json({ places: [ogallala], town: ogallala })
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      asked.push(url.split('?')[0])
      return url.includes('photon') ? photon(init) : backup()
    })
  })
  afterEach(() => vi.useRealTimers())

  const silent = (init: RequestInit) =>
    new Promise<Response>((_, reject) => {
      init.signal?.addEventListener('abort', () => reject(new Error('stopped')))
    })

  it('asks our API, and does not try Photon again', async () => {
    expect(await places.searchPlaces('Ogallala', signal)).toEqual([ogallala])
    expect(await places.nearestTown(41.1, -101.7, signal)).toEqual(ogallala)
    expect(asked).toEqual(['https://photon.komoot.io/api/', '/api/places', '/api/town'])
  })

  it('waits three seconds for a silent Photon', async () => {
    vi.useFakeTimers()
    photon = silent
    const found = places.searchPlaces('Ogallala', signal)
    await vi.advanceTimersByTimeAsync(2900)
    expect(asked).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(200)
    expect(await found).toEqual([ogallala])
  })

  it('still trusts Photon after the driver typed on', async () => {
    photon = silent
    const typing = new AbortController()
    const found = places.searchPlaces('Ogal', typing.signal)
    typing.abort()
    await expect(found).rejects.toThrow('stopped')
    photon = async () => Response.json({ features: [town('Ogallala', 'Nebraska')] })
    await places.searchPlaces('Ogallala', signal)
    expect(asked.every((url) => url.includes('photon'))).toBe(true)
  })

  it('reports an error when the backup is down too', async () => {
    backup = () => new Response('', { status: 503 })
    await expect(places.searchPlaces('Ogallala', signal)).rejects.toThrow('503')
    await expect(places.nearestTown(41.1, -101.7, signal)).rejects.toThrow('503')
  })
})
