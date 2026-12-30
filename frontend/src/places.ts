/** Address search with Photon, a free service built on OpenStreetMap. */

import { CITIES } from './cities'
import type { Place } from './trip'

const PHOTON_URL = 'https://photon.komoot.io/api/'
const US_BOX = '-125.5,24,-66,50'
/** About 15 miles: closer than this, two results with one city name are the same city. */
const SAME_CITY_DEG = 0.2
const SEARCH_TIMEOUT_MS = 5000

export const NO_PLACE = 'No US place found. Check the spelling or add the state.'
export const NO_SEARCH =
  'Address search is not answering. Choose a city from the list or type coordinates: 41.88, -87.62'

interface PhotonFeature {
  geometry: { coordinates: [number, number] }
  properties: {
    countrycode?: string
    type?: string
    name?: string
    housenumber?: string
    street?: string
    city?: string
    county?: string
    state?: string
  }
}

export async function searchPlaces(text: string, signal: AbortSignal): Promise<Place[]> {
  const typed = parseCoordinates(text)
  if (typed) return [typed]
  const query = new URLSearchParams({ q: text, limit: '8', lang: 'en', bbox: US_BOX })
  // Creeks and hills share their names with towns, and no truck goes there.
  query.append('osm_tag', '!waterway')
  query.append('osm_tag', '!natural')
  const response = await fetch(`${PHOTON_URL}?${query}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(SEARCH_TIMEOUT_MS)]),
  })
  if (!response.ok) throw new Error(`Address search answered ${response.status}`)
  const body: { features: PhotonFeature[] } = await response.json()
  return toPlaces(body.features)
}

/** Listed cities with a word that starts with the typed text, so "lake" finds Salt Lake City. */
export function matchCities(text: string): Place[] {
  const start = text.trim().toLowerCase()
  return CITIES.filter(({ name }) => {
    const lower = name.toLowerCase()
    return lower.startsWith(start) || lower.split(',')[0].includes(` ${start}`)
  })
}

/** Listed cities first, then search results that are not one of those cities again. */
export function mergePlaces(cities: Place[], found: Place[]): Place[] {
  const cityName = (place: Place) => place.name.split(',')[0].replace(/ City$/, '')
  // OpenStreetMap calls New York City "New York", without a state after it.
  const state = (place: Place) => place.name.split(', ')[1]
  const sameState = (a: Place, b: Place) => !state(a) || !state(b) || state(a) === state(b)
  const isListed = (place: Place) =>
    !/\d/.test(place.name) &&
    cities.some(
      (city) =>
        cityName(city) === cityName(place) &&
        sameState(city, place) &&
        Math.abs(city.lat - place.lat) < SAME_CITY_DEG &&
        Math.abs(city.lon - place.lon) < SAME_CITY_DEG,
    )
  return [...cities, ...found.filter((place) => !isListed(place))]
}

/** The best match for text that was typed without choosing from the list: "chic" is Chicago. */
export async function findPlace(text: string, signal: AbortSignal): Promise<Place | null> {
  const typed = text.trim().toLowerCase()
  if (!typed) return null
  const names = CITIES.map((city) => ({ city, name: city.name.toLowerCase() }))
  const { city } =
    names.find(({ name }) => name === typed || name.split(',')[0] === typed) ??
    names.find(({ name }) => name.startsWith(typed)) ??
    {}
  return city ?? (await searchPlaces(text, signal))[0] ?? null
}

/** Keep US results, and only the first of several with the same name. */
export function toPlaces(features: PhotonFeature[]): Place[] {
  const places = new Map<string, Place>()
  for (const { geometry, properties } of features) {
    if (properties.countrycode !== 'US') continue
    const name = placeLabel(properties)
    const [lon, lat] = geometry.coordinates
    if (name && !places.has(name)) places.set(name, { name, lat, lon })
  }
  return [...places.values()].slice(0, 5)
}

function placeLabel(p: PhotonFeature['properties']): string {
  const street = [p.housenumber, p.street].filter(Boolean).join(' ')
  const area = p.type === 'city' ? undefined : (p.city ?? p.county)
  const parts = [p.name, street, area, p.state]
  return [...new Set(parts.filter(Boolean))].join(', ')
}

/** Accepts "41.88, -87.62", so a driver can still plan when the search is down. */
export function parseCoordinates(text: string): Place | null {
  const match = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/)
  if (!match) return null
  return { name: text.trim(), lat: Number(match[1]), lon: Number(match[2]) }
}
