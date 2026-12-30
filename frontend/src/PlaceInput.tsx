import { useEffect, useId, useRef, useState } from 'react'
import { CITIES } from './cities'
import { matchCities, mergePlaces, NO_PLACE, NO_SEARCH, searchPlaces } from './places'
import type { Place } from './trip'

const TYPING_PAUSE_MS = 250

/** What the field shows, and the place it stands for once that is known. */
export interface PlaceValue {
  text: string
  place: Place | null
}

interface Props {
  name: string
  label: string
  value: PlaceValue
  error?: string
  onChange: (value: PlaceValue) => void
}

/** A field with a list of major cities, which also takes any US address the driver types. */
export function PlaceInput({ name, label, value, error, onChange }: Props) {
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLUListElement>(null)
  const [found, setFound] = useState<Place[]>([])
  const [active, setActive] = useState(-1)
  const [open, setOpen] = useState(false)
  const [message, setMessage] = useState('')

  // A chosen place does not narrow the list, so the driver can open it and pick another city.
  const typed = value.place ? '' : value.text.trim()
  const options = typed ? mergePlaces(matchCities(typed), found) : CITIES
  const expanded = open && options.length > 0
  const current = Math.min(active, options.length - 1)

  useEffect(() => {
    setFound([])
    setMessage('')
    if (typed.length < 3) return
    const stop = new AbortController()
    const timer = setTimeout(async () => {
      try {
        const places = await searchPlaces(typed, stop.signal)
        setFound(places)
        setMessage(places.length ? '' : NO_PLACE)
      } catch {
        if (!stop.signal.aborted) setMessage(NO_SEARCH)
      }
    }, TYPING_PAUSE_MS)
    return () => {
      clearTimeout(timer)
      stop.abort()
    }
  }, [typed])

  useEffect(() => {
    if (expanded) list.current?.children[current]?.scrollIntoView({ block: 'nearest' })
  }, [expanded, current])

  function show() {
    setActive(typed ? 0 : options.findIndex((option) => option.name === value.place?.name))
    setOpen(true)
  }

  function choose(place: Place) {
    setOpen(false)
    onChange({ text: place.name, place })
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const isArrow = event.key === 'ArrowDown' || event.key === 'ArrowUp'
    if (!expanded) {
      if (!isArrow) return
      show()
    } else if (event.key === 'ArrowDown') setActive((current + 1) % options.length)
    else if (event.key === 'ArrowUp') setActive(current > 0 ? current - 1 : options.length - 1)
    else if (event.key === 'Enter' && current >= 0) choose(options[current])
    else if (event.key === 'Escape') setOpen(false)
    else return
    event.preventDefault()
  }

  const searchDown = message === NO_SEARCH
  const note = error ?? (open && (searchDown || !options.length) ? message : '')
  return (
    <div className="field place">
      <label htmlFor={id}>{label}</label>
      <input
        ref={input}
        id={id}
        name={name}
        role="combobox"
        aria-expanded={expanded}
        aria-controls={`${id}-list`}
        aria-activedescendant={expanded && current >= 0 ? `${id}-${current}` : undefined}
        aria-autocomplete="list"
        aria-invalid={Boolean(error)}
        aria-describedby={`${id}-note`}
        autoComplete="off"
        placeholder="Choose a city or type an address"
        value={value.text}
        onChange={(event) => {
          onChange({ text: event.target.value, place: null })
          setActive(event.target.value.trim() ? 0 : -1)
          setOpen(true)
        }}
        onFocus={(event) => event.target.select()}
        onClick={show}
        onBlur={() => setOpen(false)}
        onKeyDown={onKeyDown}
      />
      <button
        type="button"
        className="place-arrow"
        // The arrow keys open the list from the field, so this is not a second stop for Tab.
        tabIndex={-1}
        aria-label={`${label}: show cities`}
        // Mouse down, because the field must keep the focus or the list closes.
        onMouseDown={(event) => {
          event.preventDefault()
          input.current?.focus()
          if (expanded) setOpen(false)
          else show()
        }}
      >
        <svg viewBox="0 0 12 8" width="12" height="8" aria-hidden="true">
          <path d="M1 1l5 5 5-5" fill="none" stroke="currentColor" strokeWidth="2" />
        </svg>
      </button>
      <div className="place-menu" hidden={!expanded}>
        {/* The keys and the focus of the options are on the field: see the ARIA combobox pattern. */}
        <ul
          ref={list}
          id={`${id}-list`}
          role="listbox"
          aria-label={`${label} suggestions`}
          // Dragging the scroll bar must not take the focus from the field.
          onMouseDown={(event) => event.preventDefault()}
        >
          {options.map((option, i) => (
            <li
              key={option.name}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === current}
              onClick={() => choose(option)}
            >
              {option.name}
            </li>
          ))}
        </ul>
        {/* The menu covers the note under the field, which screen readers get. */}
        {searchDown && (
          <p className="note" aria-hidden="true">
            {NO_SEARCH}
          </p>
        )}
      </div>
      <p id={`${id}-note`} className={error ? 'note error' : 'note'} role="status">
        {note}
      </p>
    </div>
  )
}
