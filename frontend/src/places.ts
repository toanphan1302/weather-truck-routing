/**
 * Address search with Photon, a free service built on OpenStreetMap.
 * When it does not answer, our own API asks TomTom instead.
 */

import { withTimeout } from './abort'
import { CITIES } from './cities'
import type { Place } from './trip'

const PHOTON_URL = 'https://photon.komoot.io/api/'
const NEAREST_URL = 'https://photon.komoot.io/reverse'
const TOWN_RADIUS_KM = 50
/** Close to the limits in backend/trips/views.py, which checks every place again. */
const US_BOX = '-125.5,24,-66,50'
/** About 15 miles: closer than this, two results with one city name are the same city. */
const SAME_CITY_DEG = 0.2
/** Short, because the backup is ready. */
const PHOTON_TIMEOUT_MS = 3000
/** Longer than the server's own limit for two calls to TomTom. */
const BACKUP_TIMEOUT_MS = 12_000

export const NO_PLACE = 'No US place found. Check the spelling or add the state.'
export const NO_SEARCH =
  'Address search is not answering. Choose a city from the list or type coordinates: 41.88, -87.62'

export const NO_TOWN = 'No US town within 30 miles of that point. Choose another one.'
export const NO_LOOKUP = 'Town search is not answering. Choose one of the city dots.'

/** What a place field shows, and the place it stands for once that is known. */
export interface PlaceValue {
  text: string
  place: Place | null
}

export type End = 'origin' | 'destination'
export type Ends = Record<End, PlaceValue>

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

/** Remembered until the page is loaded again, so the driver waits for it only once. */
let photonIsDown = false

/** What Photon finds, or the answer of our own API when Photon does not respond. */
async function askPhoton<T>(
  url: string,
  query: URLSearchParams,
  signal: AbortSignal,
  read: (features: PhotonFeature[]) => T,
  backup: () => Promise<T>,
): Promise<T> {
  if (photonIsDown) return backup()
  try {
    const response = await fetch(`${url}?${query}`, {
      signal: withTimeout(signal, PHOTON_TIMEOUT_MS),
    })
    if (!response.ok) throw new Error(`Photon answered ${response.status}`)
    const body: { features: PhotonFeature[] } = await response.json()
    return read(body.features)
  } catch (error) {
    if (signal.aborted) throw error // the driver typed on, which says nothing about Photon
    photonIsDown = true
    return backup()
  }
}

async function askBackup<T>(path: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(path, { signal: withTimeout(signal, BACKUP_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`Backup search answered ${response.status}`)
  return response.json()
}

export async function searchPlaces(text: string, signal: AbortSignal): Promise<Place[]> {
  const typed = parseCoordinates(text)
  if (typed) return [typed]
  const query = new URLSearchParams({ q: text, limit: '8', lang: 'en', bbox: US_BOX })
  // Creeks and hills share their names with towns, and no truck goes there.
  query.append('osm_tag', '!waterway')
  query.append('osm_tag', '!natural')
  return askPhoton(PHOTON_URL, query, signal, toPlaces, async () => {
    const path = `/api/places?${new URLSearchParams({ text })}`
    return (await askBackup<{ places: Place[] }>(path, signal)).places
  })
}

/** The closest US town to a point on the map, or null when there is none around. */
export async function nearestTown(
  lat: number,
  lon: number,
  signal: AbortSignal,
): Promise<Place | null> {
  const query = new URLSearchParams({
    lat: lat.toFixed(4),
    lon: lon.toFixed(4),
    lang: 'en',
    layer: 'city',
    radius: String(TOWN_RADIUS_KM),
    limit: '10', // near a border the first ones can be in another country
  })
  const closest = (features: PhotonFeature[]) => toPlaces(features)[0] ?? null
  return askPhoton(NEAREST_URL, query, signal, closest, async () => {
    const path = `/api/town?${new URLSearchParams({ at: `${lat.toFixed(4)},${lon.toFixed(4)}` })}`
    return (await askBackup<{ town: Place | null }>(path, signal)).town
  })
}

/**
 * The field a place chosen on the map belongs to: From first, then To.
 * Null when the driver must say which: both are filled, or this place is already in the other one.
 */
export function emptyEnd(ends: Ends, place: Place): End | null {
  const isEmpty = (end: End) => !ends[end].text.trim()
  if (isEmpty('origin')) return ends.destination.text === place.name ? null : 'origin'
  if (isEmpty('destination')) return ends.origin.text === place.name ? null : 'destination'
  return null
}

/**
 * Listed cities with a word that starts with the typed text, so "lake" finds Salt Lake City.
 * The best match comes first: the exact name, then names that start with the text.
 */
export function matchCities(text: string): Place[] {
  const typed = text.trim().toLowerCase()
  const rank = ({ name }: Place) => {
    const full = name.toLowerCase()
    const city = full.split(',')[0]
    if (full === typed || city === typed) return 0
    if (full.startsWith(typed)) return 1
    return city.includes(` ${typed}`) ? 2 : 3
  }
  return CITIES.filter((city) => rank(city) < 3).sort((a, b) => rank(a) - rank(b))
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

/** The place for text that was typed without a choice: the first one the list shows. */
export async function findPlace(text: string, signal: AbortSignal): Promise<Place | null> {
  if (!text.trim()) return null
  return matchCities(text)[0] ?? (await searchPlaces(text, signal))[0] ?? null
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
