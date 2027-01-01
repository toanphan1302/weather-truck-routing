import { memo, useEffect, useRef, useState } from 'react'
import { PlaceInput } from './PlaceInput'
import { type End, type Ends, findPlace, NO_PLACE, NO_SEARCH, type PlaceValue } from './places'
import {
  DEFAULT_INTERVAL_MI,
  DEFAULT_TIME_ZONE,
  exampleTrip,
  INTERVALS_MI,
  MAX_DAYS_AHEAD,
  MAX_LOAD_LB,
  nextFullHour,
  type Place,
  TIME_ZONES,
  type Trip,
} from './trip'

interface Props {
  initial: Trip | null
  busy: boolean
  /** A problem the API found, with the name of the field it belongs to. */
  error: { field: string | null; message: string } | null
  /** A place chosen on the map. A new object fills its field again. */
  picked: { end: End; place: Place } | null
  onSubmit: (trip: Trip) => void
  onEdit: (field: string) => void
  /** The map shows what the two place fields hold. */
  onEnds: (ends: Ends) => void
}

const FIELDS = ['origin', 'destination', 'departure', 'load_lb']

export const TripForm = memo(function TripForm(props: Props) {
  const { initial, busy, error, picked, onSubmit, onEdit, onEnds } = props
  const [origin, setOrigin] = useState(() => toValue(initial?.origin))
  const [destination, setDestination] = useState(() => toValue(initial?.destination))
  // Null until the driver sets a time: the field then follows the clock.
  const [ownDeparture, setOwnDeparture] = useState(initial?.departure || null)
  const [timeZone, setTimeZone] = useState(initial?.timeZone ?? DEFAULT_TIME_ZONE)
  const [load, setLoad] = useState(String(initial?.loadLb ?? ''))
  const [intervalMi, setIntervalMi] = useState(initial?.intervalMi ?? DEFAULT_INTERVAL_MI)
  const [missing, setMissing] = useState<Record<string, string>>({})
  const [searching, setSearching] = useState(false)
  const search = useRef<AbortController | null>(null)
  const form = useRef<HTMLFormElement>(null)
  const departureField = useRef<HTMLInputElement>(null)

  function focusFirst(wrong: (field: string) => boolean) {
    const field = FIELDS.find(wrong)
    if (field) form.current?.querySelector<HTMLInputElement>(`[name=${field}]`)?.focus()
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new error moves the focus
  useEffect(() => {
    if (error?.field) focusFirst((field) => field === error.field)
  }, [error])

  useEffect(() => onEnds({ origin, destination }), [origin, destination, onEnds])

  // biome-ignore lint/correctness/useExhaustiveDependencies: only a new choice fills a field
  useEffect(() => {
    if (!picked) return
    const set = picked.end === 'origin' ? setOrigin : setDestination
    edit(picked.end, set)(toValue(picked.place))
  }, [picked])

  function fieldError(field: string) {
    return missing[field] ?? (error?.field === field ? error.message : undefined)
  }

  /** Stop looking up the typed places, which would submit the values from before a change. */
  function cancelSearch() {
    search.current?.abort()
    setSearching(false)
  }

  /** An edit cancels the search and clears the field's error. */
  function edit<T>(field: string, set: (value: T) => void) {
    return (value: T) => {
      cancelSearch()
      setMissing(({ [field]: _, ...others }) => others)
      onEdit(field)
      set(value)
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault()
    if (busy || searching) return
    const problems: Record<string, string> = {}
    if (!origin.text.trim()) problems.origin = 'Choose a city or type an address.'
    if (!destination.text.trim()) problems.destination = 'Choose a city or type an address.'
    // The value of a half-filled field is empty, which would mean "the next full hour".
    if (departureField.current?.validity.badInput)
      problems.departure = 'Finish the date and time, or clear both.'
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
      onSubmit({
        origin: from,
        destination: to,
        departure: ownDeparture ?? nextFullHour(timeZone),
        timeZone,
        loadLb: Number(load),
        intervalMi,
      })
    }
  }

  function runExample() {
    if (busy) return
    const trip = exampleTrip(timeZone)
    cancelSearch()
    setOrigin(toValue(trip.origin))
    setDestination(toValue(trip.destination))
    setOwnDeparture(null)
    setLoad(String(trip.loadLb))
    setIntervalMi(trip.intervalMi)
    setMissing({})
    onSubmit(trip)
  }

  const isEmpty = !origin.text && !destination.text && !load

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
            ref={departureField}
            id="departure"
            name="departure"
            type="datetime-local"
            value={ownDeparture ?? nextFullHour(timeZone)}
            aria-invalid={Boolean(fieldError('departure'))}
            aria-describedby="departure-note"
            onChange={(event) => edit('departure', setOwnDeparture)(event.target.value)}
          />
          <p id="departure-note" className={fieldError('departure') ? 'note error' : 'note'}>
            {fieldError('departure') ?? `Up to ${MAX_DAYS_AHEAD} days ahead`}
          </p>
        </div>
        <div className="field">
          <label htmlFor="time-zone">Time zone</label>
          <select
            id="time-zone"
            name="time_zone"
            value={timeZone}
            aria-describedby="time-zone-note"
            // A new zone changes the moment of departure, so an old error no longer counts.
            onChange={(event) => edit('departure', setTimeZone)(event.target.value)}
          >
            {Object.entries(TIME_ZONES).map(([zone, name]) => (
              <option key={zone} value={zone}>
                {name}
              </option>
            ))}
          </select>
          <p id="time-zone-note" className="note">
            For all times
          </p>
        </div>
      </div>
      <div className="field">
        <label htmlFor="load">Load weight (lb)</label>
        <input
          id="load"
          name="load_lb"
          type="number"
          inputMode="numeric"
          min={0}
          max={MAX_LOAD_LB}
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
        <button type="submit" className="primary" aria-disabled={busy || searching}>
          {busy || searching ? 'Comparing routes…' : 'Compare routes'}
        </button>
        {isEmpty ? (
          <button type="button" className="plain" aria-disabled={busy} onClick={runExample}>
            Try an example trip
          </button>
        ) : (
          <button type="button" className="plain" onClick={startOver}>
            Start over
          </button>
        )}
      </div>
    </form>
  )
})

/** Open the page without the trip in its link. A normal refresh would load that trip again. */
function startOver() {
  window.location.assign(window.location.pathname)
}

function toValue(place?: Place): PlaceValue {
  return { text: place?.name ?? '', place: place ?? null }
}
