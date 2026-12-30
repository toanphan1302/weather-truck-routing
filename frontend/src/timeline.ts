/** Turns checkpoints into stretches of one risk level, and finds the truck at any time. */

import type { LonLat, Route } from './api'
import type { Level } from './risk'

export interface Stretch {
  level: Level
  start: number // epoch seconds
  end: number
  line: LonLat[]
}

/** How much of the slider's hours each stretch takes, in seconds. Stretches after the end get 0. */
export function shownSeconds(stretch: Stretch, sliderEnd: number): number {
  return Math.max(0, Math.min(sliderEnd, stretch.end) - Math.min(sliderEnd, stretch.start))
}

/** Join neighbouring checkpoints that have the same level. */
export function stretches(route: Route): Stretch[] {
  const { checkpoints } = route
  const result: Stretch[] = []
  checkpoints.forEach((checkpoint, i) => {
    // Each checkpoint stands for the road halfway to its neighbours.
    const start = i === 0 ? checkpoint.eta : (checkpoints[i - 1].eta + checkpoint.eta) / 2
    const end =
      i === checkpoints.length - 1 ? checkpoint.eta : (checkpoint.eta + checkpoints[i + 1].eta) / 2
    const last = result.at(-1)
    if (last?.level === checkpoint.level) {
      last.end = end
      last.line.push(...checkpoint.line.slice(1))
    } else {
      result.push({ level: checkpoint.level, start, end, line: [...checkpoint.line] })
    }
  })
  return result
}

/** Returns a function that gives the truck's place at a time. It waits at both ends. */
export function truckTracker(route: Route): (epochSeconds: number) => LonLat {
  const points: LonLat[] = []
  const miles: number[] = []
  for (const { line, start_mi, end_mi } of route.checkpoints) {
    const walked = [0]
    for (let i = 1; i < line.length; i++) {
      const [lon, lat] = line[i]
      const [lastLon, lastLat] = line[i - 1]
      const dx = (lon - lastLon) * Math.cos((lat * Math.PI) / 180)
      walked.push(walked[i - 1] + Math.hypot(dx, lat - lastLat))
    }
    const total = walked.at(-1) || 1
    line.forEach((point, i) => {
      points.push(point)
      miles.push(start_mi + ((end_mi - start_mi) * walked[i]) / total)
    })
  }
  const etas = route.checkpoints.map((checkpoint) => checkpoint.eta)
  const marks = route.checkpoints.map((checkpoint) => checkpoint.mile)
  const lons = points.map((point) => point[0])
  const lats = points.map((point) => point[1])

  return (time) => {
    const mile = interpolate(time, etas, marks)
    return [interpolate(mile, miles, lons), interpolate(mile, miles, lats)]
  }
}

/** Linear interpolation over ascending xs, held at the ends. */
export function interpolate(x: number, xs: number[], ys: number[]): number {
  if (x <= xs[0]) return ys[0]
  if (x >= xs[xs.length - 1]) return ys[ys.length - 1]
  let low = 0
  let high = xs.length - 1
  while (high - low > 1) {
    const middle = (low + high) >> 1
    if (xs[middle] < x) low = middle
    else high = middle
  }
  const span = xs[high] - xs[low]
  return span ? ys[low] + ((ys[high] - ys[low]) * (x - xs[low])) / span : ys[low]
}
