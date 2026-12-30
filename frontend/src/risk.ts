/** Risk levels and their look. The levels themselves are always decided by the API. */

export type Level = 'low' | 'moderate' | 'high' | 'severe' | 'no_travel' | 'unknown'

/** From best to worst. The position matches the number the API uses in the heatmap. */
export const RISK_LEVELS = ['low', 'moderate', 'high', 'severe', 'no_travel'] as const

export const LEVEL_LABEL: Record<Level, string> = {
  low: 'Low',
  moderate: 'Moderate',
  high: 'High',
  severe: 'Severe',
  no_travel: 'No Travel',
  unknown: 'Unknown',
}

/** Blue for Low, not green: it stays apart from orange and red for colour-blind drivers. */
export const LEVEL_COLOR: Record<Level, string> = {
  low: '#3a86a8',
  moderate: '#e9c237',
  high: '#e8832a',
  severe: '#c4312b',
  no_travel: '#4b1d52',
  unknown: '#8a9299',
}

export type Layer = 'risk' | 'wind' | 'rain' | 'snow'

interface LayerInfo {
  label: string
  unit: string
  /** The values where Moderate, High, Severe and No Travel begin. */
  limits: [number, number, number, number]
}

/** The same limits as backend/trips/risk.py. Tests on both sides hold the numbers of the brief. */
export const LAYERS: Record<Layer, LayerInfo> = {
  risk: { label: 'Risk', unit: '', limits: [1, 2, 3, 4] },
  wind: { label: 'Wind', unit: 'mph', limits: [25, 35, 45, 55] },
  rain: { label: 'Rain', unit: 'in/hr', limits: [0.1, 0.25, 0.5, 1] },
  snow: { label: 'Snow', unit: 'in/hr', limits: [0.5, 1, 2, 3] },
}

/**
 * Put a value on a 0 to 5 scale where each whole number starts a new risk band.
 * All layers then share one colour ramp: 35 mph of wind and 0.25 in/hr of rain are both 2.
 * Colours blend from the middle of one band to the middle of the next, so a value on a limit has
 * an even mix of two colours. The checkpoints show the exact level.
 */
export function bandPosition(layer: Layer, value: number): number {
  if (layer === 'risk') return value + 0.5 // the middle of the band
  const { limits } = LAYERS[layer]
  let start = 0
  for (let band = 0; band < limits.length; band++) {
    const end = limits[band]
    if (value < end) return band + (value - start) / (end - start)
    start = end
  }
  const lastWidth = limits[3] - limits[2]
  return 4 + Math.min(1, (value - limits[3]) / lastWidth)
}

/** Routes arrive best first, so A is always the best one. */
export const routeLetter = (index: number) => String.fromCharCode(65 + index)
