/** The trip a driver asks for, and its form as a link that can be shared. */

export interface Place {
  name: string
  lat: number
  lon: number
}

export interface Trip {
  origin: Place
  destination: Place
  /** A time in timeZone, for example 2027-01-02T08:00. Empty: the next full hour. */
  departure: string
  /** One of TIME_ZONES. The app shows every time of the trip in it. */
  timeZone: string
  loadLb: number
  intervalMi: number
}

export const INTERVALS_MI = [10, 25, 50]
export const DEFAULT_INTERVAL_MI = 25
export const DEFAULT_TIME_ZONE = 'America/Chicago'
// The API checks these three again: keep them equal to the values in backend/trips/views.py.
export const TIME_ZONES: Record<string, string> = {
  'America/New_York': 'Eastern',
  'America/Chicago': 'Central',
  'America/Denver': 'Mountain',
  'America/Los_Angeles': 'Pacific',
}
export const MAX_DAYS_AHEAD = 7
export const MAX_LOAD_LB = 80_000

/** A time as the local text a datetime-local field uses. */
export function localTime(epochSeconds: number, timeZone: string): string {
  // Swedish dates are written 2027-01-02 08:15, which is almost the format we need.
  const text = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(epochSeconds * 1000)
  return text.replace(' ', 'T')
}

/** The next full hour, so the form starts with today's date. */
export function nextFullHour(timeZone: string): string {
  return localTime((Math.floor(Date.now() / 3_600_000) + 1) * 3600, timeZone)
}

/** Interstate 80 through Wyoming is known for its wind, so there is often something to see. */
export function exampleTrip(timeZone: string): Trip {
  return {
    origin: { name: 'Salt Lake City, Utah', lat: 40.7608, lon: -111.891 },
    destination: { name: 'Omaha, Nebraska', lat: 41.2565, lon: -95.9345 },
    departure: nextFullHour(timeZone),
    timeZone,
    loadLb: 42_000,
    intervalMi: DEFAULT_INTERVAL_MI,
  }
}

export function tripToQuery(trip: Trip): string {
  const place = ({ lat, lon }: Place) => `${lat.toFixed(5)},${lon.toFixed(5)}`
  return new URLSearchParams({
    from: place(trip.origin),
    from_name: trip.origin.name,
    to: place(trip.destination),
    to_name: trip.destination.name,
    depart: trip.departure,
    zone: trip.timeZone,
    load: String(trip.loadLb),
    every: String(trip.intervalMi),
  }).toString()
}

export function tripFromQuery(query: string): Trip | null {
  const values = new URLSearchParams(query)
  const place = (key: string): Place | null => {
    const parts = (values.get(key) ?? '').split(',').map(Number)
    if (parts.length !== 2 || !parts.every(Number.isFinite)) return null
    const [lat, lon] = parts
    return { lat, lon, name: values.get(`${key}_name`) || `${lat}, ${lon}` }
  }
  const origin = place('from')
  const destination = place('to')
  const departure = values.get('depart')
  const timeZone = values.get('zone') ?? ''
  const loadLb = Number(values.get('load') || NaN) // an empty load is not 0 lb
  const intervalMi = Number(values.get('every'))
  if (!origin || !destination || !departure || !Number.isFinite(loadLb)) return null
  // Without its zone, the departure would be a wrong moment.
  if (!Object.hasOwn(TIME_ZONES, timeZone)) return null
  return {
    origin,
    destination,
    departure,
    timeZone,
    loadLb,
    intervalMi: INTERVALS_MI.includes(intervalMi) ? intervalMi : DEFAULT_INTERVAL_MI,
  }
}
