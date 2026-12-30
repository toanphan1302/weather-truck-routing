import { useEffect, useMemo, useRef, useState } from 'react'
import type { Plan } from './api'
import { formatTime } from './format'
import { routeLetter } from './Results'
import { LEVEL_LABEL } from './risk'
import { stretches } from './timeline'

const HOURS = 48
const TICKS = [0, 12, 24, 36, 48]
const PLAY_HOURS_PER_SECOND = 3

interface Props {
  plan: Plan
  selectedId: string
  hour: number
  onHour: (hour: number) => void
  onSelect: (routeId: string) => void
}

const percent = (hour: number) => `${(Math.min(HOURS, Math.max(0, hour)) / HOURS) * 100}%`

/** The forecast slider, with each route drawn as a strip of road on the same hours. */
export function TimeSlider({ plan, selectedId, hour, onHour, onSelect }: Props) {
  const [playing, setPlaying] = useState(false)
  const position = useRef(hour)
  position.current = hour

  useEffect(() => {
    if (!playing) return
    // Time starts at the first frame: its clock can be slightly behind the click.
    let last: number | null = null
    let frame = requestAnimationFrame(function step(now) {
      const next = position.current + ((now - (last ?? now)) / 1000) * PLAY_HOURS_PER_SECOND
      last = now
      onHour(Math.min(HOURS, next))
      if (next >= HOURS) setPlaying(false)
      else frame = requestAnimationFrame(step)
    })
    return () => cancelAnimationFrame(frame)
  }, [playing, onHour])

  function togglePlay() {
    if (!playing && hour >= HOURS) onHour(0)
    setPlaying(!playing)
  }

  function onKeyDown(event: React.KeyboardEvent) {
    const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key]
    if (!step) return
    event.preventDefault()
    setPlaying(false)
    onHour(Math.min(HOURS, Math.max(0, Math.round(hour) + step)))
  }

  const time = formatTime(plan.departure + hour * 3600, plan.time_zone, true)
  return (
    <section className="time" aria-label="Forecast time">
      <div className="time-head">
        <button type="button" className="play" onClick={togglePlay}>
          <svg viewBox="0 0 16 16" aria-hidden="true">
            {playing ? <path d="M4 3h3v10H4zM9 3h3v10H9z" /> : <path d="M4 2.5v11l9-5.5z" />}
          </svg>
          {playing ? 'Pause' : 'Play'}
        </button>
        <p>
          <strong>{time}</strong>
          <span>{hour < 0.05 ? 'Departure' : `${hour.toFixed(0)} h after departure`}</span>
        </p>
      </div>
      <div className="time-axis">
        <div className="playhead" style={{ left: percent(hour) }} />
        <input
          type="range"
          min={0}
          max={HOURS}
          step={0.1}
          value={hour}
          aria-label="Forecast hour"
          aria-valuetext={time}
          onKeyDown={onKeyDown}
          onChange={(event) => {
            setPlaying(false)
            onHour(Number(event.target.value))
          }}
        />
        <Strips plan={plan} selectedId={selectedId} onSelect={onSelect} />
      </div>
    </section>
  )
}

function Strips({ plan, selectedId, onSelect }: Pick<Props, 'plan' | 'selectedId' | 'onSelect'>) {
  // These do not change while the slider moves.
  return useMemo(() => {
    const toHour = (time: number) => (time - plan.departure) / 3600
    return (
      <>
        {plan.routes.map((route, i) => (
          <button
            key={route.id}
            type="button"
            className={route.id === selectedId ? 'strip selected' : 'strip'}
            aria-pressed={route.id === selectedId}
            aria-label={`Show route ${routeLetter(i)}, ${route.name}`}
            onClick={() => onSelect(route.id)}
          >
            <span className="shield">{routeLetter(i)}</span>
            <span className="road" style={{ width: percent(toHour(route.checkpoints.at(-1)!.eta)) }}>
              {stretches(route).map((stretch) => (
                <i
                  key={stretch.start}
                  className={stretch.level}
                  title={LEVEL_LABEL[stretch.level]}
                  style={{ flexGrow: Math.max(0, clip(toHour(stretch.end)) - clip(toHour(stretch.start))) }}
                />
              ))}
            </span>
          </button>
        ))}
        <div className="ticks" aria-hidden="true">
          {TICKS.map((tick) => (
            <span key={tick} style={{ left: percent(tick) }}>
              {tickLabel(plan.departure + tick * 3600, plan.time_zone)}
            </span>
          ))}
        </div>
      </>
    )
  }, [plan, selectedId, onSelect])
}

const clip = (hour: number) => Math.min(HOURS, hour)

function tickLabel(time: number, timeZone: string): string {
  const options = { timeZone, weekday: 'short', hour: 'numeric' } as const
  return new Intl.DateTimeFormat('en-US', options).format(time * 1000)
}
