/**
 * Draws the corridor heatmap on a canvas that MapLibre stretches over the map.
 *
 * The slow part (which forecasts affect which pixel) is done once per trip. A slider move then
 * only blends four numbers per pixel, so the map can follow the slider at full frame rate.
 */

import type { Heat, Plan } from './api'
import { bandPosition, type Layer, LEVEL_COLOR, RISK_LEVELS } from './risk'

const MAX_SIZE = 560
const MILES_PER_DEGREE = 69
const FADE_MI = 5
const RAMP_STEPS = 500
const MAX_BAND = 5

const mercatorY = (lat: number) => Math.log(Math.tan(Math.PI / 4 + (lat * Math.PI) / 360))
const latFromMercator = (y: number) => (Math.atan(Math.exp(y)) * 360) / Math.PI - 90

export type Corners = [[number, number], [number, number], [number, number], [number, number]]

export class HeatRenderer {
  readonly canvas = document.createElement('canvas')
  readonly corners: Corners
  private readonly context: CanvasRenderingContext2D
  private readonly image: ImageData
  private readonly colors: Uint32Array
  // For each visible pixel: its place in the image, its fade, and four cells with weights.
  private pixels = new Uint32Array(0)
  private fades = new Uint8Array(0)
  private cells = new Int16Array(0)
  private weights = new Float32Array(0)

  constructor(plan: Plan) {
    const { cells, cell_size_deg: size, width_mi: width } = plan.corridor
    const lats = cells.map((cell) => cell[0])
    const lons = cells.map((cell) => cell[1])
    const north = Math.max(...lats) + size / 2
    const south = Math.min(...lats) - size / 2
    const west = Math.min(...lons) - size / 2
    const east = Math.max(...lons) + size / 2
    this.corners = [
      [west, north],
      [east, north],
      [east, south],
      [west, south],
    ]

    const top = mercatorY(north)
    const tall = top - mercatorY(south)
    const wide = ((east - west) * Math.PI) / 180
    const scale = MAX_SIZE / Math.max(tall, wide)
    this.canvas.width = Math.max(1, Math.round(wide * scale))
    this.canvas.height = Math.max(1, Math.round(tall * scale))
    this.context = this.canvas.getContext('2d')!
    this.image = this.context.createImageData(this.canvas.width, this.canvas.height)
    this.colors = colorRamp()

    const rowLats = Array.from({ length: this.canvas.height }, (_, row) =>
      latFromMercator(top - ((row + 0.5) / this.canvas.height) * tall),
    )
    const columnLon = (column: number) =>
      west + ((column + 0.5) / this.canvas.width) * (east - west)
    const distances = this.distancesToRoad(plan, rowLats, west, east, width)
    this.linkPixels(cells, size, width, rowLats, columnLon, distances)
  }

  /** Miles from each pixel to the closest road. Pixels outside the corridor stay at infinity. */
  private distancesToRoad(
    plan: Plan,
    rowLats: number[],
    west: number,
    east: number,
    width: number,
  ): Float32Array {
    const { width: columns, height: rows } = this.canvas
    const distances = new Float32Array(columns * rows).fill(Infinity)
    const lonPerColumn = (east - west) / columns
    for (const [lon, lat] of roadPoints(plan)) {
      const milesPerLon = MILES_PER_DEGREE * Math.cos((lat * Math.PI) / 180)
      const reach = Math.ceil(width / milesPerLon / lonPerColumn)
      const center = Math.floor((lon - west) / lonPerColumn)
      for (let row = 0; row < rows; row++) {
        const dy = (rowLats[row] - lat) * MILES_PER_DEGREE
        if (Math.abs(dy) > width) continue
        const last = Math.min(columns - 1, center + reach)
        for (let column = Math.max(0, center - reach); column <= last; column++) {
          const dx = (west + (column + 0.5) * lonPerColumn - lon) * milesPerLon
          const index = row * columns + column
          const distance = Math.hypot(dx, dy)
          if (distance < distances[index]) distances[index] = distance
        }
      }
    }
    return distances
  }

  private linkPixels(
    cells: [number, number][],
    size: number,
    width: number,
    rowLats: number[],
    columnLon: (column: number) => number,
    distances: Float32Array,
  ) {
    const gridKey = (row: number, column: number) => row * 10_000 + column
    const lookup = new Map(
      cells.map(([lat, lon], i) => [gridKey(Math.round(lat / size), Math.round(lon / size)), i]),
    )
    const columns = this.canvas.width
    const visible = distances.reduce((count, d) => count + (d <= width ? 1 : 0), 0)
    this.pixels = new Uint32Array(visible)
    this.fades = new Uint8Array(visible)
    this.cells = new Int16Array(visible * 4).fill(-1)
    this.weights = new Float32Array(visible * 4)

    let next = 0
    distances.forEach((distance, index) => {
      if (distance > width) return
      const lat = rowLats[Math.floor(index / columns)] / size
      const lon = columnLon(index % columns) / size
      const row = Math.floor(lat)
      const column = Math.floor(lon)
      const up = smooth(lat - row)
      const right = smooth(lon - column)
      const corners = [
        [row, column, (1 - up) * (1 - right)],
        [row, column + 1, (1 - up) * right],
        [row + 1, column, up * (1 - right)],
        [row + 1, column + 1, up * right],
      ]
      corners.forEach(([r, c, weight], i) => {
        this.cells[next * 4 + i] = lookup.get(gridKey(r, c)) ?? -1
        this.weights[next * 4 + i] = weight
      })
      this.pixels[next] = index
      this.fades[next] = Math.round(255 * Math.min(1, (width - distance) / FADE_MI))
      next++
    })
  }

  /** Draw one layer at a time in epoch seconds. */
  draw(heat: Heat, layer: Layer, time: number) {
    const values = valuesAt(heat, layer, time)
    const { pixels, fades, cells, weights, colors } = this
    const output = new Uint32Array(this.image.data.buffer)
    for (let p = 0; p < pixels.length; p++) {
      const band = blend(values, cells, weights, p * 4)
      if (Number.isNaN(band)) {
        output[pixels[p]] = 0 // no forecast here: leave the map clear
        continue
      }
      const color = colors[Math.round((band / MAX_BAND) * RAMP_STEPS)]
      const alpha = ((color >>> 24) * fades[p]) >> 8
      output[pixels[p]] = ((alpha << 24) | (color & 0xffffff)) >>> 0
    }
    this.context.putImageData(this.image, 0, 0)
  }
}

/**
 * Each cell's place on the risk scale at a time, or NaN without a forecast.
 *
 * Wind is measured on the hour, so it moves smoothly to the next hour. Rain, snow and risk belong
 * to a whole hour, so they hold until the next one. The checkpoints read the forecast this way too.
 */
export function valuesAt(heat: Heat, layer: Layer, time: number): Float32Array {
  const frames = heat.layers[layer]
  const last = frames.length - 1
  const position = Math.min(last, Math.max(0, (time - heat.first_hour) / 3600))
  const before = Math.floor(position)
  const after = Math.min(before + 1, last)
  const part = layer === 'wind' ? position - before : 0
  return Float32Array.from(frames[before], (a, cell) => {
    const b = part ? frames[after][cell] : a
    if (a === null || b === null) return NaN
    return bandPosition(layer, a + (b - a) * part)
  })
}

/**
 * The weighted average of a pixel's four cells, which start at `first`.
 *
 * A cell of -1 is outside the corridor and does not count. A cell with the value NaN has no
 * forecast. When those hold most of the weight the answer is NaN, because the colour of a cell
 * further away would hide the gap.
 */
export function blend(
  values: ArrayLike<number>,
  cells: ArrayLike<number>,
  weights: ArrayLike<number>,
  first: number,
): number {
  let sum = 0
  let known = 0
  let missing = 0
  for (let i = first; i < first + 4; i++) {
    if (cells[i] < 0) continue
    const value = values[cells[i]]
    if (Number.isNaN(value)) missing += weights[i]
    else {
      sum += value * weights[i]
      known += weights[i]
    }
  }
  return known < 0.01 || missing > known ? NaN : sum / known
}

const smooth = (x: number) => x * x * (3 - 2 * x)

/** Road points close enough together that the corridor has a smooth edge. */
function roadPoints(plan: Plan): [number, number][] {
  const points: [number, number][] = []
  for (const route of plan.routes) {
    let last: [number, number] | null = null
    for (const { line } of route.checkpoints) {
      for (const point of line) {
        if (last) {
          const gap = Math.hypot(point[0] - last[0], point[1] - last[1])
          if (gap < 0.05) continue
          const steps = Math.ceil(gap / 0.08)
          for (let i = 1; i < steps; i++) {
            points.push([
              last[0] + ((point[0] - last[0]) * i) / steps,
              last[1] + ((point[1] - last[1]) * i) / steps,
            ])
          }
        }
        points.push(point)
        last = point
      }
    }
  }
  return points
}

/** Colours as 32-bit ABGR numbers, the byte order canvas pixels use. */
function colorRamp(): Uint32Array {
  const stops = RISK_LEVELS.map((level) => {
    const hex = parseInt(LEVEL_COLOR[level].slice(1), 16)
    return [hex >> 16, (hex >> 8) & 255, hex & 255]
  })
  const ramp = new Uint32Array(RAMP_STEPS + 1)
  for (let i = 0; i <= RAMP_STEPS; i++) {
    const band = (i / RAMP_STEPS) * MAX_BAND
    // Each colour is pure in the middle of its band and blends towards the next.
    const place = Math.min(stops.length - 1, Math.max(0, band - 0.5))
    const from = Math.floor(place)
    const to = Math.min(from + 1, stops.length - 1)
    const [r, g, b] = stops[from].map((v, c) => Math.round(v + (stops[to][c] - v) * (place - from)))
    // Calm weather stays faint so the roads and towns under it can still be read.
    const alpha = Math.round(
      255 * (band < 1 ? 0.12 + 0.2 * band : Math.min(0.78, 0.32 + 0.3 * (band - 1))),
    )
    ramp[i] = ((alpha << 24) | (b << 16) | (g << 8) | r) >>> 0
  }
  return ramp
}
