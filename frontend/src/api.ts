import type { Layer, Level } from './risk'
import type { Trip } from './trip'

export type LonLat = [number, number]

export interface Checkpoint {
  mile: number
  location: LonLat
  near: string | null
  eta: number // epoch seconds
  level: Level
  causes: ('wind' | 'rain' | 'snow')[]
  load_rule_applied: boolean
  weather: {
    wind_mph: number
    gust_mph: number | null
    rain_in_hr: number
    snow_in_hr: number
  } | null
  estimated_from_mi: number | null
  start_mi: number // the stretch of road this checkpoint stands for
  end_mi: number
  line: LonLat[]
}

export interface Route {
  id: string
  name: string
  provider: string
  via: string | null
  distance_mi: number
  duration_s: number
  average_risk: number | null // null: no forecast on any part of the route
  miles_by_level: Record<Level, number>
  checkpoints: Checkpoint[]
}

export type Rule = 'no_travel' | 'unknown' | 'severe' | 'high' | 'average' | 'time'

/** One question on the way to the recommendation. */
export interface DecisionStep {
  rule: Rule
  values: (number | null)[] // in the order of Plan.routes; null: the route was already out
  left: string[] // ids of the routes that are still in after this step
}

export interface Plan {
  departure: number
  time_zone: string
  load_lb: number
  interval_mi: number
  forecast_grid_mi: number
  heatmap_hours: number
  notices: string[]
  recommended_id: string | null
  explanation: {
    status: 'recommended' | 'do_not_travel' | 'unsure'
    headline: string
    reason: string
    caution: string | null
    tradeoff: string | null
  }
  decision: DecisionStep[] // the steps that were needed, in order
  routes: Route[] // best first
  corridor: { cells: [number, number][]; cell_size_deg: number; width_mi: number }
}

export interface Heat {
  first_hour: number // epoch seconds of the first frame
  missing_cells: number
  /** layers[name][hour][cell], in the order of corridor.cells */
  layers: Record<Layer, (number | null)[][]>
}

export class ApiError extends Error {
  field: string | null
  constructor(message: string, field: string | null = null) {
    super(message)
    this.field = field
  }
}

async function get<T>(path: string, query: Record<string, string>, signal: AbortSignal) {
  let response: Response
  try {
    response = await fetch(`${path}?${new URLSearchParams(query)}`, { signal })
  } catch (error) {
    if (signal.aborted) throw error
    throw new ApiError('The app could not reach its server. Check your connection and try again.')
  }
  const body = await response.json().catch(() => null)
  if (!response.ok || !body) {
    const known = body?.error
    throw new ApiError(
      known?.message ?? 'The server did not finish this request. Try again in a minute.',
      known?.field ?? null,
    )
  }
  return body as T
}

export function fetchPlan(trip: Trip, signal: AbortSignal) {
  return get<Plan>(
    '/api/plan',
    {
      origin: `${trip.origin.lat},${trip.origin.lon}`,
      destination: `${trip.destination.lat},${trip.destination.lon}`,
      departure: trip.departure,
      time_zone: trip.timeZone,
      load_lb: String(trip.loadLb),
      interval_mi: String(trip.intervalMi),
    },
    signal,
  )
}

export function fetchHeat(plan: Plan, signal: AbortSignal) {
  return get<Heat>(
    '/api/heatmap',
    {
      cells: plan.corridor.cells.map((cell) => cell.join(',')).join(';'),
      departure: String(plan.departure),
      load_lb: String(plan.load_lb),
    },
    signal,
  )
}
