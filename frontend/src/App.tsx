import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react'
import { ApiError, type Checkpoint, fetchHeat, fetchPlan, type Heat, type Plan } from './api'
import { LayerPicker } from './LayerPicker'
import { MapBoundary } from './MapBoundary'
import { Results } from './Results'
import type { Layer } from './risk'
import { TimeSlider } from './TimeSlider'
import { type Trip, tripFromQuery, tripToQuery } from './trip'
import { TripForm } from './TripForm'

// The map library is large. The form can be used while it loads.
const MapView = lazy(() => import('./MapView'))

export function App() {
  const [sharedTrip] = useState(() => tripFromQuery(window.location.search))
  const [shown, setShown] = useState<{ trip: Trip; plan: Plan } | null>(null)
  const [stale, setStale] = useState(false) // a newer trip was asked for
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [opened, setOpened] = useState<{ checkpoint: Checkpoint } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ApiError | null>(null)
  const [heat, setHeat] = useState<Heat | null>(null)
  const [heatFailed, setHeatFailed] = useState(false)
  const [layer, setLayer] = useState<Layer>('risk')
  const [hour, setHour] = useState(0)
  const lastTrip = useRef<Trip | null>(null)
  const planRequest = useRef<AbortController | null>(null)
  const heatRequest = useRef<AbortController | null>(null)
  const plan = shown?.plan ?? null

  const loadHeat = useCallback(async (forPlan: Plan) => {
    heatRequest.current?.abort()
    const { signal } = (heatRequest.current = new AbortController())
    setHeat(null)
    setHeatFailed(false)
    try {
      const found = await fetchHeat(forPlan, signal)
      if (!signal.aborted) setHeat(found)
    } catch {
      if (!signal.aborted) setHeatFailed(true)
    }
  }, [])

  const compare = useCallback(
    async (trip: Trip) => {
      planRequest.current?.abort()
      const { signal } = (planRequest.current = new AbortController())
      lastTrip.current = trip
      setBusy(true)
      setStale(true)
      setError(null)
      try {
        const found = await fetchPlan(trip, signal)
        if (signal.aborted) return
        window.history.replaceState(null, '', `?${tripToQuery(trip)}`)
        setShown({ trip, plan: found })
        setStale(false)
        setSelectedId(found.recommended_id ?? found.routes[0].id)
        setOpened(null)
        setHour(0)
        setBusy(false)
        loadHeat(found)
      } catch (problem) {
        if (signal.aborted) return
        setBusy(false)
        setError(problem instanceof ApiError ? problem : new ApiError('Something went wrong.'))
      }
    },
    [loadHeat],
  )

  useEffect(() => {
    if (sharedTrip) compare(sharedTrip)
    return () => {
      planRequest.current?.abort()
      heatRequest.current?.abort()
    }
  }, [sharedTrip, compare])

  const shownTrip = shown?.trip
  const checkAgain = useCallback(() => {
    if (shownTrip) compare(shownTrip)
  }, [compare, shownTrip])
  const clearError = useCallback(
    (field: string) => setError((current) => (current?.field === field ? null : current)),
    [],
  )
  const openCheckpoint = useCallback((checkpoint: Checkpoint) => setOpened({ checkpoint }), [])

  return (
    <div className={`app${plan ? ' has-plan' : ''}${stale ? ' stale' : ''}`}>
      <main className="panel">
        <h1>Weather-aware truck routing</h1>
        <TripForm
          initial={sharedTrip}
          busy={busy}
          error={error}
          onSubmit={compare}
          onEdit={clearError}
        />
        {error && !error.field && (
          <div className="notice problem" role="alert">
            <p>{error.message}</p>
            <button
              type="button"
              className="plain"
              onClick={() => lastTrip.current && compare(lastTrip.current)}
            >
              Try again
            </button>
          </div>
        )}
        {busy && (
          <p className="notice" role="status">
            Finding truck routes and checking the weather along each one. A long trip can take
            about 10 seconds.
          </p>
        )}
        {shown && selectedId && (
          <Results
            trip={shown.trip}
            plan={shown.plan}
            selectedId={selectedId}
            onSelect={setSelectedId}
            onOpenCheckpoint={openCheckpoint}
            onCheckAgain={checkAgain}
          />
        )}
        <footer className="small">
          Addresses by <a href="https://photon.komoot.io/">Photon</a>, map by{' '}
          <a href="https://openfreemap.org/">OpenFreeMap</a>, city names by{' '}
          <a href="https://www.geonames.org/">GeoNames</a>, weather by{' '}
          <a href="https://open-meteo.com/">Open-Meteo</a>. A forecast can be wrong: check road
          conditions before you drive.
        </footer>
      </main>
      <div className="stage">
        <div className="map-area">
          <MapBoundary>
            <Suspense fallback={<p className="map-loading">Loading the map…</p>}>
            <MapView
              plan={plan}
              heat={heat}
              selectedId={selectedId}
              layer={layer}
              hour={hour}
              opened={opened}
              onSelect={setSelectedId}
            />
            </Suspense>
          </MapBoundary>
          {plan && <LayerPicker layer={layer} loading={!heat && !heatFailed} onLayer={setLayer} />}
        </div>
        {plan && selectedId && (
          <>
            {heatFailed && (
              <p className="notice problem" role="alert">
                The heatmap did not load. The routes and their risk do not depend on it.{' '}
                <button type="button" className="plain" onClick={() => loadHeat(plan)}>
                  Load the heatmap again
                </button>
              </p>
            )}
            {heat !== null && heat.missing_cells > 0 && (
              <p className="notice">
                {heat.missing_cells} of {plan.corridor.cells.length} heatmap areas have no
                forecast for some or all hours. They are left clear then, which does not mean Low risk.{' '}
                <button type="button" className="plain" onClick={() => loadHeat(plan)}>
                  Load the heatmap again
                </button>
              </p>
            )}
            <TimeSlider
              plan={plan}
              selectedId={selectedId}
              hour={hour}
              onHour={setHour}
              onSelect={setSelectedId}
            />
          </>
        )}
      </div>
    </div>
  )
}
