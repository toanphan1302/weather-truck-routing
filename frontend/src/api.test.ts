import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ApiError, fetchHeat, fetchPlan, type Plan } from './api'
import savedPlan from './fixtures/plan.json'
import type { Trip } from './trip'

const plan = savedPlan as unknown as Plan
const trip: Trip = {
  origin: { name: 'Denver, Colorado', lat: 39.74, lon: -104.98 },
  destination: { name: 'Omaha, Nebraska', lat: 41.26, lon: -95.93 },
  departure: '2027-01-02T08:00',
  timeZone: 'America/Denver',
  loadLb: 42_000,
  intervalMi: 50,
}
const { signal } = new AbortController()
const send = vi.fn()

beforeEach(() => {
  send.mockReset()
  vi.stubGlobal('fetch', send)
})
afterEach(() => vi.unstubAllGlobals())

const sent = () => {
  const url = new URL(send.mock.calls[0][0], 'http://app')
  return { path: url.pathname, ...Object.fromEntries(url.searchParams) }
}

it('asks for a plan with every value in its own field', async () => {
  send.mockResolvedValue(Response.json(savedPlan))
  expect(await fetchPlan(trip, signal)).toEqual(plan)
  expect(sent()).toEqual({
    path: '/api/plan',
    origin: '39.74,-104.98',
    destination: '41.26,-95.93',
    departure: '2027-01-02T08:00',
    time_zone: 'America/Denver',
    load_lb: '42000',
    interval_mi: '50',
  })
})

it('asks for the heatmap of the places, time and load of the plan', async () => {
  send.mockResolvedValue(Response.json({}))
  await fetchHeat(plan, signal)
  expect(sent()).toEqual({
    path: '/api/heatmap',
    cells: plan.corridor.cells.map(([lat, lon]) => `${lat},${lon}`).join(';'),
    departure: String(plan.departure),
    load_lb: String(plan.load_lb),
  })
})

it('passes on the message and the field of an API error', async () => {
  const error = { code: 'input', message: 'This time has passed.', field: 'departure' }
  send.mockResolvedValue(Response.json({ error }, { status: 400 }))
  await expect(fetchPlan(trip, signal)).rejects.toMatchObject({
    message: 'This time has passed.',
    field: 'departure',
  })
})

it('has its own message when the answer is not from the API or there is no answer', async () => {
  send.mockResolvedValueOnce(new Response('<h1>Bad gateway</h1>', { status: 502 }))
  await expect(fetchPlan(trip, signal)).rejects.toThrow(/did not finish/)
  send.mockRejectedValueOnce(new TypeError('Failed to fetch'))
  await expect(fetchPlan(trip, signal)).rejects.toBeInstanceOf(ApiError)
})

it('does not turn a cancelled request into an error message', async () => {
  const stop = new AbortController()
  stop.abort()
  const cancelled = new DOMException('Aborted', 'AbortError')
  send.mockRejectedValue(cancelled)
  await expect(fetchPlan(trip, stop.signal)).rejects.toBe(cancelled)
})
