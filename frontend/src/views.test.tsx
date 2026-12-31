/** Renders the views to text with a saved answer of the API. */

import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it, vi } from 'vitest'
import type { Plan } from './api'
import savedPlan from './fixtures/plan.json'
import { Results } from './Results'
import { TimeSlider } from './TimeSlider'
import { TripForm } from './TripForm'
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
const ignore = () => {}

const results = (shown: Plan) =>
  renderToStaticMarkup(
    <Results
      trip={trip}
      plan={shown}
      selectedId={shown.routes[0].id}
      onSelect={ignore}
      onOpenCheckpoint={ignore}
      onCheckAgain={ignore}
    />,
  )

it('shows the trip, the reason and every checkpoint of the chosen route', () => {
  const html = results(plan)
  expect(html).toContain('Denver, Colorado to Omaha, Nebraska')
  expect(html).toContain(plan.explanation.reason)
  expect(html.match(/class="badge"/g)).toHaveLength(1)
  expect(html.match(/class="when"/g)).toHaveLength(plan.routes[0].checkpoints.length)
  expect(html).not.toContain('Check the weather again')
  expect(html).toContain('All times are in ')
})

it('shows how the route was chosen, up to the question that decided', () => {
  const calm = results(plan)
  expect(calm.match(/Same\. Go on\./g)).toHaveLength(3)
  expect(calm).toContain('A wins. Stop here.')
  expect(calm).not.toContain('Not needed')
  // When Severe miles decide, the three questions after it are not needed.
  const [travel, unknown, severe] = plan.decision
  const decision = [
    travel,
    unknown,
    { ...severe, values: [0, 20, 30], left: severe.left.slice(0, 1) },
  ]
  expect(results({ ...plan, decision }).match(/Not needed/g)).toHaveLength(3)
})

it('takes the look of the sign from the status of the API', () => {
  for (const status of ['recommended', 'do_not_travel', 'unsure'] as const) {
    const explanation = { ...plan.explanation, status }
    expect(results({ ...plan, explanation })).toContain(`class="sign ${status}"`)
  }
})

it('says where a checkpoint is, or that it is on the open road', () => {
  const [first, second, ...others] = plan.routes[0].checkpoints
  const checkpoints = [{ ...first, near: 'Denver, CO' }, { ...second, near: null }, ...others]
  const html = results({ ...plan, routes: [{ ...plan.routes[0], checkpoints }] })
  expect(html).toContain('near Denver, CO')
  expect(html).toContain('open road')
})

it('offers another check when part of a route has no forecast', () => {
  const [route] = plan.routes
  const miles_by_level = { ...route.miles_by_level, unknown: 12 }
  const html = results({ ...plan, routes: [{ ...route, miles_by_level }] })
  expect(html).toContain('Check the weather again')
  expect(html).toContain('Unknown 12 mi')
})

it('takes the length of the slider from the plan, with one strip for each route', () => {
  const slider = (heatmap_hours: number) =>
    renderToStaticMarkup(
      <TimeSlider
        plan={{ ...plan, heatmap_hours }}
        selectedId={plan.routes[0].id}
        hour={0}
        onHour={ignore}
        onSelect={ignore}
      />,
    )
  expect(slider(48)).toContain('max="48"')
  expect(slider(24)).toContain('max="24"')
  expect(slider(48).match(/class="strip/g)).toHaveLength(plan.routes.length)
})

it.each([
  ['an empty form', null, '2027-01-02T10:00'],
  ['a link without a departure', { ...trip, departure: '' }, '2027-01-02T09:00'],
])('starts %s with the next full hour', (_, initial, expected) => {
  vi.useFakeTimers()
  vi.setSystemTime('2027-01-02T15:20:00Z')
  const html = renderToStaticMarkup(
    <TripForm initial={initial} busy={false} error={null} onSubmit={ignore} onEdit={ignore} />,
  )
  vi.useRealTimers()
  expect(html).toContain(`value="${expected}"`)
})

it('fills the form from a shared link and shows an error at its field', () => {
  const error = { field: 'departure', message: 'This time has passed.' }
  const html = renderToStaticMarkup(
    <TripForm initial={trip} busy={false} error={error} onSubmit={ignore} onEdit={ignore} />,
  )
  expect(html).toContain('value="Denver, Colorado"')
  expect(html).toContain('value="2027-01-02T08:00"')
  expect(html).toContain('value="42000"')
  expect(html).toMatch(/id="departure-note" class="note error">This time has passed/)
})
