import { memo, useEffect, useRef, useState } from 'react'
import { PlaceInput, type PlaceValue } from './PlaceInput'
import { findPlace, NO_PLACE, NO_SEARCH } from './places'
import {
  DEFAULT_INTERVAL_MI,
  exampleTrip,
  INTERVALS_MI,
  MAX_DAYS_AHEAD,
  nextHour,
  type Place,
  type Trip,
} from './trip'

interface Props {
  initial: Trip | null
  busy: boolean
  /** A problem the API found, with the name of the field it belongs to. */
  error: { field: string | null; message: string } | null
  onSubmit: (trip: Trip) => void
  onEdit: (field: string) => void
}

const FIELDS = ['origin', 'destination', 'departure', 'load_lb']
/** The easternmost zone of the mainland, so the first value is never in the past at the origin. */
const FIRST_ZONE = 'America/New_York'

export const TripForm = memo(function TripForm(props: Props) {
  const { initial, busy, error, onSubmit, onEdit } = props
  const [origin, setOrigin] = useState(() => toValue(initial?.origin))
  const [destination, setDestination] = useState(() => toValue(initial?.destination))
  const [departure, setDeparture] = useState(initial?.departure ?? nextHour(FIRST_ZONE))
  const [load, setLoad] = useState(String(initial?.loadLb ?? ''))
  const [intervalMi, setIntervalMi] = useState(initial?.intervalMi ?? DEFAULT_INTERVAL_MI)
  const [missing, setMissing] = useState<Record<string, string>>({})
  const [searching, setSearching] = useState(false)
  const search = useRef<AbortController | null>(null)
  const form = useRef<HTMLFormElement>(null)

  function focusFirst(wrong: (field: string) => boolean) {
    const field = FIELDS.find(wrong)
    if (field) form.current?.querySelector<HTMLInputElement>(`[name=${field}]`)?.focus()
  }

  useEffect(() => {
    if (error?.field) focusFirst((field) => field === error.field)
  }, [error])

  function fieldError(field: string) {
    return missing[field] ?? (error?.field === field ? error.message : undefined)
  }

  /** An edit cancels a search that would submit the old values, and clears the field's error. */
  function edit<T>(field: string, set: (value: T) => void) {
    return (value: T) => {
      search.current?.abort()
      setSearching(false)
      setMissing(({ [field]: _, ...others }) => others)
      onEdit(field)
      set(value)
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    const problems: Record<string, string> = {}
    if (!origin.text.trim()) problems.origin = 'Choose a city or type an address.'
    if (!destination.text.trim()) problems.destination = 'Choose a city or type an address.'
    if (!departure) problems.departure = 'Enter a departure date and time.'
    if (load.trim() === '') problems.load_lb = 'Enter the weight of your load. Use 0 if empty.'
    setMissing(problems)
    focusFirst((field) => field in problems)
    if (Object.keys(problems).length) return

    const stop = new AbortController()
    search.current = stop
    setSearching(true)
    async function resolve(field: string, value: PlaceValue, set: (value: PlaceValue) => void) {
      if (value.place) return value.place
      try {
        const place = await findPlace(value.text, stop.signal)
        if (stop.signal.aborted) return null
        // Show the full name, so the driver sees which Springfield the trip uses.
        if (place) set(toValue(place))
        else problems[field] = NO_PLACE
        return place
      } catch {
        problems[field] = NO_SEARCH
        return null
      }
    }
    const [from, to] = await Promise.all([
      resolve('origin', origin, setOrigin),
      resolve('destination', destination, setDestination),
    ])
    if (stop.signal.aborted) return
    setSearching(false)
    setMissing(problems)
    focusFirst((field) => field in problems)
    if (from && to) {
      onSubmit({ origin: from, destination: to, departure, loadLb: Number(load), intervalMi })
    }
  }

  function runExample() {
    const trip = exampleTrip()
    edit('origin', setOrigin)(toValue(trip.origin))
    setDestination(toValue(trip.destination))
    setDeparture(trip.departure)
    setLoad(String(trip.loadLb))
    setIntervalMi(trip.intervalMi)
    setMissing({})
    onSubmit(trip)
  }

  return (
    <form ref={form} className="trip-form" onSubmit={submit} noValidate>
      <PlaceInput
        name="origin"
        label="From"
        value={origin}
        error={fieldError('origin')}
        onChange={edit('origin', setOrigin)}
      />
      <PlaceInput
        name="destination"
        label="To"
        value={destination}
        error={fieldError('destination')}
        onChange={edit('destination', setDestination)}
      />
      <div className="field-row">
        <div className="field">
          <label htmlFor="departure">Departure</label>
          <input
            id="departure"
            name="departure"
            type="datetime-local"
            value={departure}
            aria-invalid={Boolean(fieldError('departure'))}
            aria-describedby="departure-note"
            onChange={(event) => edit('departure', setDeparture)(event.target.value)}
          />
          <p id="departure-note" className={fieldError('departure') ? 'note error' : 'note'}>
            {fieldError('departure') ??
              `Local time at the origin, up to ${MAX_DAYS_AHEAD} days ahead`}
          </p>
        </div>
        <div className="field">
          <label htmlFor="load">Load weight (lb)</label>
          <input
            id="load"
            name="load_lb"
            type="number"
            inputMode="numeric"
            min={0}
            max={80000}
            step={500}
            placeholder="42000"
            value={load}
            aria-invalid={Boolean(fieldError('load_lb'))}
            aria-describedby="load-note"
            onChange={(event) => edit('load_lb', setLoad)(event.target.value)}
          />
          <p id="load-note" className={fieldError('load_lb') ? 'note error' : 'note'}>
            {fieldError('load_lb') ?? 'Cargo only, without the truck'}
          </p>
        </div>
      </div>
      <fieldset className="choices">
        <legend>Check the weather every</legend>
        {INTERVALS_MI.map((miles) => (
          <label key={miles}>
            <input
              type="radio"
              name="interval"
              checked={intervalMi === miles}
              onChange={() => edit('interval_mi', setIntervalMi)(miles)}
            />
            <span>{miles} miles</span>
          </label>
        ))}
      </fieldset>
      <div className="actions">
        <button type="submit" className="primary" disabled={busy || searching}>
          {busy || searching ? 'Comparing routes…' : 'Compare routes'}
        </button>
        <button type="button" className="plain" disabled={busy} onClick={runExample}>
          Try an example trip
        </button>
      </div>
    </form>
  )
})

function toValue(place?: Place): PlaceValue {
  return { text: place?.name ?? '', place: place ?? null }
}
