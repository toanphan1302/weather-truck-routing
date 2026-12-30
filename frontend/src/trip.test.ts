import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { withTimeout } from './abort'
import { CITIES } from './cities'
import { findPlace, matchCities, mergePlaces, parseCoordinates, toPlaces } from './places'
import {
  exampleTrip,
  localTime,
  nextFullHour,
  type Place,
  TIME_ZONES,
  type Trip,
  tripFromQuery,
  tripToQuery,
} from './trip'

const trip: Trip = {
  origin: { name: "Coeur d'Alene & Post Falls, Idaho", lat: 47.67768, lon: -116.78047 },
  destination: { name: 'Omaha, Nebraska', lat: 41.2565, lon: -95.9345 },
  departure: '2027-01-02T08:00',
  timeZone: 'America/Los_Angeles',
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
    expect(tripFromQuery(tripToQuery(trip).replace('load=0', 'load='))).toBeNull()
  })

  it('ignores a link without a known time zone, because its departure is unclear', () => {
    const link = tripToQuery(trip)
    expect(tripFromQuery(link.replace('zone=America%2FLos_Angeles', 'zone=toString'))).toBeNull()
    expect(tripFromQuery(link.replace('&zone=', '&x='))).toBeNull()
  })

  it('falls back to 25 miles for an unknown checkpoint distance', () => {
    expect(tripFromQuery(tripToQuery(trip).replace('every=10', 'every=3'))?.intervalMi).toBe(25)
  })
})

it('writes a time as the local time of a zone', () => {
  const time = Date.parse('2027-01-02T05:20:00Z') / 1000
  expect(localTime(time, 'America/New_York')).toBe('2027-01-02T00:20')
  expect(localTime(time, 'America/Denver')).toBe('2027-01-01T22:20')
})

describe('the departure the form starts with', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime('2027-01-02T05:20:00Z')
  })
  afterEach(() => vi.useRealTimers())

  it("is the next full hour, with today's date in the chosen time zone", () => {
    expect(Object.keys(TIME_ZONES).map(nextFullHour)).toEqual([
      '2027-01-02T01:00',
      '2027-01-02T00:00',
      '2027-01-01T23:00',
      '2027-01-01T22:00',
    ])
    expect(exampleTrip('America/Denver')).toMatchObject({
      departure: '2027-01-01T23:00',
      timeZone: 'America/Denver',
    })
  })

  it('moves to the next hour on the hour, so it is never in the past', () => {
    vi.setSystemTime('2027-01-02T06:00:00Z')
    expect(nextFullHour('America/New_York')).toBe('2027-01-02T02:00')
  })
})

describe('withTimeout', () => {
  it('stops with the other signal', () => {
    const other = new AbortController()
    const signal = withTimeout(other.signal, 60_000)
    expect(signal.aborted).toBe(false)
    other.abort()
    expect(signal.aborted).toBe(true)
    expect(withTimeout(other.signal, 60_000).aborted).toBe(true)
  })

  it('stops after the time', () => {
    vi.useFakeTimers()
    const signal = withTimeout(new AbortController().signal, 5000)
    vi.advanceTimersByTime(4999)
    expect(signal.aborted).toBe(false)
    vi.advanceTimersByTime(1)
    expect(signal.aborted).toBe(true)
    vi.useRealTimers()
  })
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

  it('puts the exact name first, then names that start with the text', () => {
    const found = names(matchCities('san'))
    expect(found[0]).toMatch(/^San/)
    for (const [i, city] of names(CITIES).entries()) {
      const name = city.split(',')[0]
      expect(names(matchCities(name))[0].split(',')[0], `city ${i}`).toBe(name)
    }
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
    ['lake', 'Salt Lake City, Utah'],
  ])('takes %j as a listed city without a search', async (text, name) => {
    expect((await findPlace(text, signal))?.name).toBe(name)
    expect(search).not.toHaveBeenCalled()
  })

  it.each(['Yorktown', '100 Omaha Street'])(
    'searches for %j, which is no listed city',
    async (text) => {
      expect(await findPlace(text, signal)).toBeNull()
      expect(search).toHaveBeenCalledOnce()
    },
  )

  it('finds nothing for empty text', async () => {
    expect(await findPlace('  ', signal)).toBeNull()
  })
})
