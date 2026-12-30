import { describe, expect, it } from 'vitest'
import type { Checkpoint, LonLat, Route } from './api'
import type { Level } from './risk'
import { interpolate, shownSeconds, stretches, truckTracker } from './timeline'

/** A straight road going east: one hour and one degree between checkpoints. */
function road(...levels: Level[]): Route {
  const last = levels.length - 1
  const checkpoints = levels.map((level, i) => {
    const start = Math.max(0, i - 0.5)
    const end = Math.min(last, i + 0.5)
    const line: LonLat[] = [
      [start, 40],
      [end, 40],
    ]
    return {
      level,
      line,
      mile: i * 50,
      eta: i * 3600,
      start_mi: start * 50,
      end_mi: end * 50,
    } as Checkpoint
  })
  return { checkpoints } as Route
}

describe('stretches', () => {
  it('joins neighbours with the same level and changes halfway between checkpoints', () => {
    const result = stretches(road('low', 'low', 'high', 'low'))
    expect(result.map((s) => [s.level, s.start / 3600, s.end / 3600])).toEqual([
      ['low', 0, 1.5],
      ['high', 1.5, 2.5],
      ['low', 2.5, 3],
    ])
    expect(result[0].line.at(-1)).toEqual(result[1].line[0])
  })

  it('does not change the road of the checkpoints it joins', () => {
    const route = road('low', 'low', 'low')
    stretches(route)
    expect(route.checkpoints.every((c) => c.line.length === 2)).toBe(true)
  })
})

it('cuts a stretch at the end of the slider', () => {
  const stretch = { level: 'low' as const, start: 100, end: 300, line: [] }
  expect([400, 200, 50].map((end) => shownSeconds(stretch, end))).toEqual([200, 100, 0])
})

describe('truckTracker', () => {
  const at = truckTracker(road('low', 'low', 'low'))

  it('is at each checkpoint at its arrival time, and between them in between', () => {
    expect(at(3600)[0]).toBeCloseTo(1)
    expect(at(5400)[0]).toBeCloseTo(1.5)
  })

  it('waits at the origin before the trip and at the destination after it', () => {
    expect(at(-100)).toEqual([0, 40])
    expect(at(1e6)).toEqual([2, 40])
  })
})

it('interpolates, holds the ends and survives equal neighbours', () => {
  expect(interpolate(5, [0, 10], [0, 100])).toBe(50)
  expect(interpolate(-1, [0, 10], [3, 100])).toBe(3)
  expect(interpolate(1, [0, 1, 1, 2], [0, 5, 7, 9])).not.toBeNaN()
})
