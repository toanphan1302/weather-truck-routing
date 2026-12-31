import { memo, useState } from 'react'
import type { Checkpoint, Plan, Route } from './api'
import { Decision } from './Decision'
import {
  checkpointNotes,
  describeWeather,
  formatDuration,
  formatMiles,
  formatTime,
  zoneName,
} from './format'
import { LEVEL_LABEL, type Level, RISK_LEVELS, routeLetter } from './risk'
import { TIME_ZONES, type Trip } from './trip'

interface Props {
  /** The trip this plan answers, which can differ from what the form says now. */
  trip: Trip
  plan: Plan
  selectedId: string
  onSelect: (routeId: string) => void
  onOpenCheckpoint: (checkpoint: Checkpoint) => void
  onCheckAgain: () => void
}

export const Results = memo(function Results(props: Props) {
  const { trip, plan, selectedId, onSelect, onOpenCheckpoint, onCheckAgain } = props
  const { headline, reason, tradeoff, caution } = plan.explanation
  return (
    <section className="results" aria-label="Results">
      <p className="shown-trip">
        <strong>
          {trip.origin.name} to {trip.destination.name}
        </strong>
        <span>
          Leaves {formatTime(plan.departure, plan.time_zone, true)} with{' '}
          {plan.load_lb.toLocaleString('en-US')} lb
        </span>
      </p>
      <div className={`sign ${plan.explanation.status}`}>
        <h2>{headline}</h2>
        <p>{reason}</p>
        {tradeoff && <p>{tradeoff}</p>}
        {caution && <p>{caution}</p>}
      </div>
      <Decision plan={plan} />
      {plan.notices.map((notice) => (
        <p key={notice} className="notice">
          {notice}
        </p>
      ))}
      {plan.routes.some((route) => route.miles_by_level.unknown > 0) && (
        <p className="notice">
          Some forecasts did not arrive. The free weather service may have reached its limit, which
          can take up to an hour to reset.{' '}
          <button type="button" className="plain" onClick={onCheckAgain}>
            Check the weather again
          </button>
        </p>
      )}
      <ol className="routes">
        {plan.routes.map((route, i) => (
          <RouteItem
            key={route.id}
            route={route}
            letter={routeLetter(i)}
            plan={plan}
            selected={route.id === selectedId}
            onSelect={onSelect}
            onOpenCheckpoint={onOpenCheckpoint}
          />
        ))}
      </ol>
      <CopyLink />
      <p className="small">
        All times are in {TIME_ZONES[plan.time_zone]} Time (
        {zoneName(plan.departure, plan.time_zone)}), on the whole trip. They count driving only,
        without rest, fuel or loading stops. Forecasts come from points about{' '}
        {plan.forecast_grid_mi} miles apart.
      </p>
    </section>
  )
})

interface RouteItemProps extends Omit<Props, 'trip' | 'selectedId' | 'onCheckAgain'> {
  route: Route
  letter: string
  selected: boolean
}

function RouteItem(props: RouteItemProps) {
  const { route, letter, plan, selected, onSelect, onOpenCheckpoint } = props
  const arrival = plan.departure + route.duration_s
  const levels: Level[] = [...RISK_LEVELS].reverse()
  const present = [...levels, 'unknown' as const].filter((l) => route.miles_by_level[l] > 0)
  return (
    <li className={selected ? 'route selected' : 'route'}>
      <button
        type="button"
        className="route-head"
        aria-expanded={selected}
        onClick={() => onSelect(route.id)}
      >
        <span className="shield">{letter}</span>
        <span className="route-title">
          <strong>{route.name}</strong>
          <span>
            {formatDuration(route.duration_s)}, {formatMiles(route.distance_mi)}
          </span>
        </span>
        {route.id === plan.recommended_id && <span className="badge">Recommended</span>}
      </button>
      <ul className="level-miles" aria-label="Miles at each risk level">
        {present.map((level) => (
          <li key={level}>
            <i className={`swatch ${level}`} />
            {LEVEL_LABEL[level]} {formatMiles(route.miles_by_level[level])}
          </li>
        ))}
      </ul>
      {selected && (
        <>
          <dl className="facts">
            <div>
              <dt>Arrive</dt>
              <dd>{formatTime(arrival, plan.time_zone)}</dd>
            </div>
            <div>
              <dt>Average risk</dt>
              <dd>
                {route.average_risk === null ? 'Unknown' : `${route.average_risk.toFixed(2)} of 4`}
              </dd>
            </div>
            <div>
              <dt>Route from</dt>
              <dd>{route.provider}</dd>
            </div>
          </dl>
          <h3>{route.checkpoints.length} checkpoints</h3>
          <ol className="checkpoints">
            {route.checkpoints.map((checkpoint) => (
              <li key={checkpoint.mile}>
                <button type="button" onClick={() => onOpenCheckpoint(checkpoint)}>
                  <i className={`swatch ${checkpoint.level}`} />
                  <span className="when">{formatTime(checkpoint.eta, plan.time_zone)}</span>
                  <span className="level">{LEVEL_LABEL[checkpoint.level]}</span>
                  <span className="where">
                    Mile {Math.round(checkpoint.mile).toLocaleString('en-US')},{' '}
                    {checkpoint.near ? `near ${checkpoint.near}` : 'open road'}
                  </span>
                  <span className="weather">
                    {[describeWeather(checkpoint), ...checkpointNotes(checkpoint)].join('. ')}
                  </span>
                </button>
              </li>
            ))}
          </ol>
        </>
      )}
    </li>
  )
}

function CopyLink() {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  async function copy() {
    try {
      await navigator.clipboard.writeText(window.location.href)
      setState('copied')
    } catch {
      setState('failed')
    }
  }
  return (
    <p className="share">
      <button type="button" className="plain" onClick={copy}>
        Copy link to this trip
      </button>
      <span role="status">
        {state === 'copied' && 'Link copied'}
        {state === 'failed' && 'Copy the address from your browser instead'}
      </span>
    </p>
  )
}
