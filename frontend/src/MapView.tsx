import { useEffect, useRef, useState } from 'react'
import type { Checkpoint, Heat, Plan } from './api'
import { type End, type Ends, emptyEnd, NO_LOOKUP, NO_TOWN, nearestTown } from './places'
import type { Layer } from './risk'
import type { Place } from './trip'
import { type MapPoint, TripMap } from './tripMap'

interface Props {
  plan: Plan | null
  heat: Heat | null
  selectedId: string | null
  layer: Layer
  hour: number
  /** The checkpoint to open. A new object opens it again. */
  opened: { checkpoint: Checkpoint } | null
  /** What the form holds now. The map marks both places while the driver chooses. */
  ends: Ends | null
  choosing: boolean
  busy: boolean
  onSelect: (routeId: string) => void
  onPick: (end: End, place: Place) => void
}

/** Connects React state to the map. The order of these effects matters: the plan comes first. */
export default function MapView(props: Props) {
  const { plan, heat, selectedId, layer, hour, opened, onSelect } = props
  const { ends, choosing, busy, onPick } = props
  const container = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<TripMap | null>(null)
  const [failure, setFailure] = useState<{ error: unknown } | null>(null)
  const [message, setMessage] = useState('')
  const lookup = useRef<AbortController | null>(null)
  const latestEnds = useRef(ends) // the form can change while a town is looked up
  const onPoint = useRef<(point: MapPoint) => void>(() => {})
  if (failure) throw failure.error // MapBoundary shows a message instead of the map

  // The map is made once, so it calls the newest version of this through the ref.
  useEffect(() => {
    latestEnds.current = ends
    onPoint.current = async ({ city, lat, lon }) => {
      if (busy) return
      lookup.current?.abort()
      const request = new AbortController()
      lookup.current = request
      let place: Place | null = city
      if (!place) {
        setMessage('Finding the closest town…')
        try {
          place = await nearestTown(lat, lon, request.signal)
        } catch {
          if (!request.signal.aborted) setMessage(NO_LOOKUP)
          return
        }
        if (request.signal.aborted) return
      }
      setMessage(place ? '' : NO_TOWN)
      if (!place || !latestEnds.current) return
      const chosen = place
      const end = emptyEnd(latestEnds.current, chosen)
      if (end) onPick(end, chosen)
      else map?.askEnd(chosen, (answer) => onPick(answer, chosen))
    }
  })

  useEffect(() => {
    const stop = new AbortController()
    TripMap.create(container.current!, stop.signal, onSelect, (point) =>
      onPoint.current(point),
    ).then(
      (created) => {
        if (created) setMap(created)
      },
      (error) => {
        if (!stop.signal.aborted) setFailure({ error })
      },
    )
    return () => {
      stop.abort()
      setMap(null)
    }
  }, [onSelect])

  useEffect(() => {
    if (plan) map?.setPlan(plan)
  }, [map, plan])
  useEffect(() => {
    if (selectedId) map?.setSelected(selectedId)
  }, [map, plan, selectedId])
  useEffect(() => map?.setLayer(layer), [map, layer])
  useEffect(() => map?.setHour(hour), [map, plan, hour])
  useEffect(() => map?.setHeat(heat), [map, plan, heat])
  useEffect(() => {
    if (opened) map?.openCheckpoint(opened.checkpoint)
  }, [map, opened])

  useEffect(() => map?.setChoosing(choosing), [map, choosing])
  useEffect(() => {
    if (ends) map?.setEnds(ends.origin.place, ends.destination.place)
  }, [map, ends])
  useEffect(() => {
    // A town that is still being looked up must not change the form after this.
    if (!choosing || busy) lookup.current?.abort()
    setMessage('')
  }, [choosing, busy])

  return (
    <>
      <section ref={container} className="map" aria-label="Map of the routes" />
      {map && choosing && !busy && (
        <p className="map-hint" role="status">
          {message || (ends && nextStep(ends))}
        </p>
      )}
      {map?.isPlain && (
        <p className="map-note" role="status">
          The street map did not load, so the background is empty. Routes and weather still work.
        </p>
      )}
    </>
  )
}

function nextStep({ origin, destination }: Ends): string {
  if (!origin.text.trim())
    return 'Where do you start? Click any place, also a small town. The dots are big cities.'
  if (!destination.text.trim()) return 'Where do you go? Click any place, also a small town.'
  return 'To change From or To, click any place on the map.'
}
