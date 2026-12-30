/** The trip a driver asks for, and its form as a link that can be shared. */

export interface Place {
  name: string
  lat: number
  lon: number
}

export interface Trip {
  origin: Place
  destination: Place
  departure: string // local time at the origin, for example 2027-01-02T08:00
  loadLb: number
  intervalMi: number
}

export const INTERVALS_MI = [10, 25, 50]
export const DEFAULT_INTERVAL_MI = 25
export const MAX_DAYS_AHEAD = 7

/** The next full hour, as the text a datetime-local field uses. */
export function nextHour(timeZone: string, now = new Date()): string {
  const next = new Date(now.getTime() + 3_600_000)
  // Swedish dates are written 2027-01-02 08:15, which is almost the format we need.
  const text = new Intl.DateTimeFormat('sv-SE', {
    timeZone,
    dateStyle: 'short',
    timeStyle: 'short',
  }).format(next)
  return `${text.slice(0, 10)}T${text.slice(11, 13)}:00`
}

/** Interstate 80 through Wyoming is known for its wind, so there is often something to see. */
export function exampleTrip(): Trip {
  return {
    origin: { name: 'Salt Lake City, Utah', lat: 40.7608, lon: -111.891 },
    destination: { name: 'Omaha, Nebraska', lat: 41.2565, lon: -95.9345 },
    departure: nextHour('America/Denver'),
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
  const loadLb = Number(values.get('load') ?? NaN)
  const intervalMi = Number(values.get('every'))
  if (!origin || !destination || !departure || !Number.isFinite(loadLb)) return null
  return {
    origin,
    destination,
    departure,
    loadLb,
    intervalMi: INTERVALS_MI.includes(intervalMi) ? intervalMi : DEFAULT_INTERVAL_MI,
  }
}
