import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { findPlace, matchCities, mergePlaces, parseCoordinates, toPlaces } from './places'
import { nextHour, type Place, type Trip, tripFromQuery, tripToQuery } from './trip'

const trip: Trip = {
  origin: { name: "Coeur d'Alene & Post Falls, Idaho", lat: 47.67768, lon: -116.78047 },
  destination: { name: 'Omaha, Nebraska', lat: 41.2565, lon: -95.9345 },
  departure: '2027-01-02T08:00',
  loadLb: 0,
  intervalMi: 10,
}

describe('share link', () => {
  it('gives back the same trip, also with an empty truck', () => {
    expect(tripFromQuery(tripToQuery(trip))).toEqual(trip)
  })

  it('ignores a link that is not complete', () => {
    expect(tripFromQuery('')).toBeNull()
    expect(tripFromQuery(tripToQuery(trip).replace('from=', 'x='))).toBeNull()
    expect(tripFromQuery(tripToQuery(trip).replace('load=0', 'load=heavy'))).toBeNull()
  })

  it('falls back to 25 miles for an unknown checkpoint distance', () => {
    expect(tripFromQuery(tripToQuery(trip).replace('every=10', 'every=3'))?.intervalMi).toBe(25)
  })
})

it('offers the next full hour in the given time zone', () => {
  const now = new Date('2027-01-02T05:20:00Z')
  expect(nextHour('America/New_York', now)).toBe('2027-01-02T01:00')
  expect(nextHour('America/Denver', now)).toBe('2027-01-01T23:00')
  expect(nextHour('America/Los_Angeles', new Date('2027-01-02T07:20:00Z'))).toBe(
    '2027-01-02T00:00',
  )
})

it('reads typed coordinates', () => {
  expect(parseCoordinates(' 41.88, -87.62 ')).toMatchObject({ lat: 41.88, lon: -87.62 })
  expect(parseCoordinates('41 Main Street, 5')).toBeNull()
})

it('keeps US places only, without repeats', () => {
  const place = (countrycode: string, name: string, state: string) => ({
    geometry: { coordinates: [-90, 40] as [number, number] },
    properties: { countrycode, name, state, type: 'city', county: 'Some' },
  })
  const found = toPlaces([
    place('US', 'Paris', 'Texas'),
    place('CA', 'Paris', 'Ontario'),
    place('US', 'Paris', 'Texas'),
  ])
  expect(found.map((p) => p.name)).toEqual(['Paris, Texas'])
})

describe('city list', () => {
  const names = (places: Place[]) => places.map((place) => place.name)

  it('matches the start of any word in the city name', () => {
    expect(names(matchCities('lake'))).toEqual(['Salt Lake City, Utah'])
    expect(names(matchCities('Omaha, Neb'))).toEqual(['Omaha, Nebraska'])
    expect(matchCities('123 Main Street')).toEqual([])
  })

  it('shows a listed city once, but keeps other places with that name', () => {
    const found = [
      { name: 'New York', lat: 40.713, lon: -74.006 },
      { name: 'New York, Texas', lat: 32.17, lon: -95.67 },
    ]
    expect(names(mergePlaces(matchCities('new york'), found))).toEqual([
      'New York City, New York',
      'New York, Texas',
    ])
  })

  it('keeps a city with the same name across a state line', () => {
    const listed = [{ name: 'Kansas City, Missouri', lat: 39.1, lon: -94.58 }]
    const found = [
      { name: 'Kansas City, Kansas', lat: 39.11, lon: -94.63 },
      { name: 'Kansas City, Missouri', lat: 39.1, lon: -94.58 },
    ]
    expect(names(mergePlaces(listed, found))).toEqual([
      'Kansas City, Missouri',
      'Kansas City, Kansas',
    ])
  })
})

describe('text typed without a choice from the list', () => {
  const { signal } = new AbortController()
  const search = vi.fn()
  beforeEach(() => {
    search.mockReset().mockResolvedValue(Response.json({ features: [] }))
    vi.stubGlobal('fetch', search)
  })
  afterEach(() => vi.unstubAllGlobals())

  it.each([
    [' omaha ', 'Omaha, Nebraska'],
    ['chic', 'Chicago, Illinois'],
  ])('takes %j as a listed city without a search', async (text, name) => {
    expect((await findPlace(text, signal))?.name).toBe(name)
    expect(search).not.toHaveBeenCalled()
  })

  it.each(['York', '100 Omaha Street'])('searches for %j, which is no listed city', async (text) => {
    expect(await findPlace(text, signal)).toBeNull()
    expect(search).toHaveBeenCalledOnce()
  })

  it('finds nothing for empty text', async () => {
    expect(await findPlace('  ', signal)).toBeNull()
  })
})
