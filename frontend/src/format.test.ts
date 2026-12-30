import { expect, it } from 'vitest'
import type { Checkpoint } from './api'
import { describeWeather } from './format'

const describe = (weather: Partial<Checkpoint['weather']>) =>
  describeWeather({
    weather: { wind_mph: 0, gust_mph: null, rain_in_hr: 0, snow_in_hr: 0, ...weather },
  } as Checkpoint)

it('shows the numbers that set the risk level, without rounding them over a limit', () => {
  expect(describe({ wind_mph: 34.6, gust_mph: 50.7 })).toBe('Wind 34.6 mph, gusts 51')
  expect(describe({ rain_in_hr: 0.099 })).toBe('Wind 0 mph, rain 0.099 in/hr')
  expect(describe({ snow_in_hr: 0.5 })).toBe('Wind 0 mph, snow 0.5 in/hr')
})

it('says so when there is no forecast', () => {
  expect(describeWeather({ weather: null } as Checkpoint)).toMatch(/^No forecast/)
})
