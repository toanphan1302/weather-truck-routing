/** The words and numbers of the table that shows how a route was chosen. */

import type { DecisionStep, Rule } from './api'
import { formatDuration } from './format'

/** Two safety checks, then the four preferences of the brief in their order. */
export const QUESTIONS: [Rule, string][] = [
  ['no_travel', 'No Travel miles (must\u00a0be\u00a00)'],
  ['unknown', 'No forecast (10%\u00a0at\u00a0most)'],
  ['severe', '1. Fewest Severe miles'],
  ['high', '2. Fewest High miles'],
  ['average', '3. Lowest average risk'],
  ['time', '4. Shortest time'],
]

/** Adds a decimal when two different numbers would look the same, or a small one like zero. */
function formatNumbers(values: (number | null)[], digits: number, unit = ''): string[] {
  const known = values.filter((value) => value !== null)
  const write = (value: number, places: number) =>
    value.toLocaleString('en-US', { minimumFractionDigits: places, maximumFractionDigits: places })
  const looks = new Set(known.map((value) => write(value, digits)))
  const hidden = known.some((value) => value > 0 && Number(value.toFixed(digits)) === 0)
  const places = hidden || looks.size < new Set(known).size ? digits + 1 : digits
  return values.map((value) => (value === null ? 'out' : write(value, places) + unit))
}

export function formatValues({ rule, values }: DecisionStep): string[] {
  if (rule === 'time') {
    return values.map((value) => (value === null ? 'out' : formatDuration(value)))
  }
  if (rule === 'average') return formatNumbers(values, 2)
  if (rule === 'unknown') {
    const percents = values.map((value) => (value === null ? null : value * 100))
    return formatNumbers(percents, 0, '%')
  }
  return formatNumbers(values, 0)
}

const list = new Intl.ListFormat('en-US')

/** What a step did. `before` and `after` are the letters of the routes still in. */
export function describeOutcome(rule: Rule, before: string[], after: string[]): string {
  const out = before.filter((letter) => !after.includes(letter))
  const isSafetyCheck = rule === 'no_travel' || rule === 'unknown'
  if (!after.length) return 'No route is left. Stop here.'
  if (isSafetyCheck) {
    if (out.length) return `${list.format(out)} ${out.length > 1 ? 'are' : 'is'} out.`
    return before.length > 1 ? 'All pass.' : `${after[0]} passes.`
  }
  if (after.length === 1) return `${after[0]} wins. Stop here.`
  if (rule === 'time') return `Same. ${after[0]} is listed first.`
  return out.length ? `${list.format(out)} is out. Go on.` : 'Same. Go on.'
}
