import type { Checkpoint } from './api'

export function formatDuration(seconds: number): string {
  const minutes = Math.round(seconds / 60)
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  return [hours && `${hours} h`, (rest || !hours) && `${rest} min`].filter(Boolean).join(' ')
}

export function formatMiles(miles: number): string {
  if (miles > 0 && miles < 1) return 'under 1 mi'
  return `${Math.round(miles).toLocaleString('en-US')} mi`
}

const formatters = new Map<string, Intl.DateTimeFormat>()

/** Creating a formatter is slow, and a long trip has hundreds of times to write. */
function formatter(options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = JSON.stringify(options)
  let found = formatters.get(key)
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', options)
    formatters.set(key, found)
  }
  return found
}

export function formatTime(epochSeconds: number, timeZone: string, withZone = false): string {
  return formatter({
    timeZone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: withZone ? 'short' : undefined,
  }).format(epochSeconds * 1000)
}

/** For example "Sat 8:15 AM". */
export function formatDayTime(epochSeconds: number, timeZone: string): string {
  const options = { timeZone, weekday: 'short', hour: 'numeric', minute: '2-digit' } as const
  return formatter(options).format(epochSeconds * 1000)
}

/** For example "Sat 8 AM". */
export function formatDayHour(epochSeconds: number, timeZone: string): string {
  return formatter({ timeZone, weekday: 'short', hour: 'numeric' }).format(epochSeconds * 1000)
}

export function zoneName(epochSeconds: number, timeZone: string): string {
  const parts = formatter({ timeZone, timeZoneName: 'short' })
  return (
    parts.formatToParts(epochSeconds * 1000).find((part) => part.type === 'timeZoneName')?.value ??
    timeZone
  )
}

/**
 * For example "Wind 38.2 mph, gusts 51, rain 0.12 in/hr". Leaves out rain and snow when dry.
 * Wind, rain and snow are not rounded again: they are the numbers that set the risk level.
 */
export function describeWeather(checkpoint: Checkpoint): string {
  const { weather } = checkpoint
  if (!weather) return 'No forecast for this place and time'
  const parts = [`Wind ${weather.wind_mph} mph`]
  if (weather.gust_mph !== null) parts.push(`gusts ${Math.round(weather.gust_mph)}`)
  if (weather.rain_in_hr > 0) parts.push(`rain ${weather.rain_in_hr} in/hr`)
  if (weather.snow_in_hr > 0) parts.push(`snow ${weather.snow_in_hr} in/hr`)
  return parts.join(', ')
}

/** Extra facts a driver needs to trust or question a checkpoint. */
export function checkpointNotes(checkpoint: Checkpoint): string[] {
  const notes = []
  if (checkpoint.load_rule_applied) notes.push('Raised one level because of your load weight')
  if (checkpoint.estimated_from_mi !== null)
    notes.push(`Estimated from ${checkpoint.estimated_from_mi} miles away`)
  return notes
}

export function placeName(checkpoint: Checkpoint): string {
  return checkpoint.near ? `Near ${checkpoint.near}` : 'Open road'
}
