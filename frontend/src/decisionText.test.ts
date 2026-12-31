import { expect, it } from 'vitest'
import { describeOutcome, formatValues } from './decisionText'

it('writes each kind of number, and marks a route that is already out', () => {
  expect(formatValues({ rule: 'severe', values: [0, 1234.4, null], left: [] })).toEqual([
    '0',
    '1,234',
    'out',
  ])
  expect(formatValues({ rule: 'unknown', values: [0, 0.25], left: [] })).toEqual(['0%', '25%'])
  expect(formatValues({ rule: 'average', values: [0, 0.064], left: [] })).toEqual(['0.00', '0.06'])
  expect(formatValues({ rule: 'time', values: [46440], left: [] })).toEqual(['12 h 54 min'])
})

it('adds a decimal when different numbers would look the same', () => {
  expect(formatValues({ rule: 'high', values: [10.1, 10.4], left: [] })).toEqual(['10.1', '10.4'])
  expect(formatValues({ rule: 'average', values: [0.061, 0.063], left: [] })).toEqual([
    '0.061',
    '0.063',
  ])
  // A blocked route must not look like it has no No Travel miles.
  expect(formatValues({ rule: 'no_travel', values: [0.4], left: [] })).toEqual(['0.4'])
})

it.each([
  ['no_travel', ['A', 'B'], ['A', 'B'], 'All pass.'],
  ['no_travel', ['A', 'B', 'C'], ['A'], 'B and C are out.'],
  ['no_travel', ['A', 'B'], [], 'No route is left. Stop here.'],
  ['unknown', ['A'], ['A'], 'A passes.'],
  ['severe', ['A', 'B', 'C'], ['A', 'B', 'C'], 'Same. Go on.'],
  ['high', ['A', 'B', 'C'], ['A', 'B'], 'C is out. Go on.'],
  ['average', ['A', 'B'], ['A'], 'A wins. Stop here.'],
  ['time', ['A', 'B'], ['A', 'B'], 'Same. A is listed first.'],
] as const)('says what the %s step did with %s', (rule, before, after, expected) => {
  expect(describeOutcome(rule, [...before], [...after])).toBe(expected)
})
