import { useEffect, useRef, useState } from 'react'
import type { Checkpoint, Heat, Plan } from './api'
import type { Layer } from './risk'
import { TripMap } from './tripMap'

interface Props {
  plan: Plan | null
  heat: Heat | null
  selectedId: string | null
  layer: Layer
  hour: number
  /** The checkpoint to open. A new object opens it again. */
  opened: { checkpoint: Checkpoint } | null
  onSelect: (routeId: string) => void
}

/** Connects React state to the map. The order of these effects matters: the plan comes first. */
export default function MapView({ plan, heat, selectedId, layer, hour, opened, onSelect }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const [map, setMap] = useState<TripMap | null>(null)
  const [failure, setFailure] = useState<{ error: unknown } | null>(null)
  if (failure) throw failure.error // MapBoundary shows a message instead of the map

  useEffect(() => {
    const stop = new AbortController()
    TripMap.create(container.current!, stop.signal, onSelect).then(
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

  return (
    <>
      <section ref={container} className="map" aria-label="Map of the routes" />
      {map?.isPlain && (
        <p className="map-note" role="status">
          The street map did not load, so the background is empty. Routes and weather still work.
        </p>
      )}
    </>
  )
}
