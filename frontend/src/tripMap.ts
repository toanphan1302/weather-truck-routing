/** Everything that touches MapLibre: the base map, routes, checkpoints, trucks and heatmap. */

import {
  AttributionControl,
  type CanvasSource,
  type ExpressionSpecification,
  type GeoJSONSource,
  LngLatBounds,
  Map as MapLibreMap,
  Marker,
  NavigationControl,
  Popup,
  type StyleSpecification,
  setWorkerUrl,
} from 'maplibre-gl'
import 'maplibre-gl/dist/maplibre-gl.css'
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url'
import { withTimeout } from './abort'
import type { Checkpoint, Heat, LonLat, Plan } from './api'
import { checkpointNotes, describeWeather, formatDayTime, formatTime, placeName } from './format'
import { HeatRenderer } from './heatRenderer'
import { type Layer, LEVEL_COLOR, LEVEL_LABEL, routeLetter } from './risk'
import { stretches, truckTracker } from './timeline'

setWorkerUrl(workerUrl)

const STYLE_URL = 'https://tiles.openfreemap.org/styles/positron'
const STYLE_TIMEOUT_MS = 6000
const US_BOUNDS: [number, number, number, number] = [-125, 24.5, -66.5, 49.5]
const CREDITS = [
  '<a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Weather by Open-Meteo</a>',
  '<a href="https://www.tomtom.com/" target="_blank" rel="noreferrer">Routes by TomTom</a>',
]

/** Used when the base map is down: routes and weather still show, on a plain background. */
const PLAIN_STYLE: StyleSpecification = {
  version: 8,
  glyphs: 'https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf',
  sources: {},
  layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#eef0f1' } }],
}

const LEVEL_PAINT = [
  'match',
  ['get', 'level'],
  ...Object.entries(LEVEL_COLOR).flat(),
  '#000',
] as unknown as ExpressionSpecification

interface Truck {
  id: string
  marker: Marker
  at: (time: number) => LonLat
}

export class TripMap {
  private plan: Plan | null = null
  private heat: Heat | null = null
  private renderer: HeatRenderer | null = null
  private trucks: Truck[] = []
  private destination: Marker | null = null
  private popup: Popup | null = null
  private layer: Layer = 'risk'
  private hour = 0
  /** True when the street map is down and the background is empty. */
  readonly isPlain: boolean
  private readonly map: MapLibreMap
  private readonly firstLabel: string | undefined

  private constructor(map: MapLibreMap, isPlain: boolean, onSelect: (routeId: string) => void) {
    this.map = map
    this.isPlain = isPlain
    this.firstLabel = map.getStyle().layers.find((layer) => layer.type === 'symbol')?.id
    // The large country name only hides the routes: every trip is in the US.
    for (const { id } of map.getStyle().layers) {
      if (id.startsWith('label_country')) map.setLayoutProperty(id, 'visibility', 'none')
    }
    this.addRouteLayers()
    const setCursor = (cursor: string) => {
      map.getCanvas().style.cursor = cursor
    }
    for (const layer of ['checkpoints', 'route-lines']) {
      map.on('mouseenter', layer, () => setCursor('pointer'))
      map.on('mouseleave', layer, () => setCursor(''))
    }
    // The map does not copy the canvas while the heatmap is out of view, so copy it again after.
    map.on('moveend', () => this.showCanvas())
    map.on('click', (event) => {
      const [hit] = map.queryRenderedFeatures(event.point, {
        layers: ['checkpoints', 'route-lines'],
      })
      if (!hit) return
      const route = this.plan?.routes.find((r) => r.id === hit.properties.route)
      if (!route) return
      onSelect(route.id)
      const checkpoint = route.checkpoints[hit.properties.index]
      if (checkpoint) this.openCheckpoint(checkpoint)
    })
  }

  static async create(
    container: HTMLElement,
    signal: AbortSignal,
    onSelect: (routeId: string) => void,
  ): Promise<TripMap | null> {
    const style: StyleSpecification | null = await fetch(STYLE_URL, {
      signal: withTimeout(signal, STYLE_TIMEOUT_MS),
    })
      .then((response) => (response.ok ? response.json() : null))
      .catch(() => null)
    if (signal.aborted) return null
    const map = new MapLibreMap({
      container,
      style: style ?? PLAIN_STYLE,
      bounds: US_BOUNDS,
      fitBoundsOptions: { padding: 16 },
      attributionControl: false,
      dragRotate: false,
      pitchWithRotate: false,
    })
    map.touchZoomRotate.disableRotation()
    map.addControl(new NavigationControl({ showCompass: false }), 'top-right')
    map.addControl(new AttributionControl({ compact: true, customAttribution: CREDITS }))
    signal.addEventListener('abort', () => map.remove())
    let ready = await styleLoads(map)
    const isPlain = !style || !ready
    if (!ready && !signal.aborted) {
      // An answer that is not a map style never loads.
      map.setStyle(PLAIN_STYLE, { diff: false })
      ready = await styleLoads(map)
    }
    if (signal.aborted) return null
    if (!ready) throw new Error('The map style did not load')
    return new TripMap(map, isPlain, onSelect)
  }

  private addRouteLayers() {
    const { map, firstLabel } = this
    const empty = { type: 'FeatureCollection' as const, features: [] }
    map.addSource('routes', { type: 'geojson', data: empty })
    map.addSource('checkpoints', { type: 'geojson', data: empty })
    const line = { 'line-cap': 'round', 'line-join': 'round' } as const
    map.addLayer({ id: 'route-edges', type: 'line', source: 'routes', layout: line }, firstLabel)
    map.addLayer(
      {
        id: 'route-lines',
        type: 'line',
        source: 'routes',
        layout: line,
        paint: { 'line-color': LEVEL_PAINT },
      },
      firstLabel,
    )
    map.addLayer({
      id: 'checkpoints',
      type: 'circle',
      source: 'checkpoints',
      paint: { 'circle-color': LEVEL_PAINT, 'circle-stroke-color': '#fff' },
    })
    map.addLayer({
      id: 'arrival-times',
      type: 'symbol',
      source: 'checkpoints',
      layout: {
        'text-field': ['get', 'arrival'],
        'text-font': ['Noto Sans Bold'],
        'text-size': 11,
        'text-variable-anchor': ['bottom', 'top'],
        'text-radial-offset': 0.9,
        'text-padding': 10,
      },
      paint: { 'text-color': '#1f2a30', 'text-halo-color': '#fff', 'text-halo-width': 1.6 },
    })
  }

  setPlan(plan: Plan) {
    this.plan = plan
    this.heat = null
    this.popup?.remove()
    this.showRoutes(plan)
    this.showDestination(plan)
    this.showTrucks(plan)

    if (this.map.getLayer('heat')) this.map.removeLayer('heat')
    if (this.map.getSource('heat')) this.map.removeSource('heat')
    this.renderer = new HeatRenderer(plan)
    this.map.addSource('heat', {
      type: 'canvas',
      canvas: this.renderer.canvas,
      coordinates: this.renderer.corners,
      animate: false,
    })
    this.map.addLayer(
      { id: 'heat', type: 'raster', source: 'heat', paint: { 'raster-fade-duration': 0 } },
      'route-edges',
    )

    const bounds = new LngLatBounds()
    for (const route of plan.routes)
      for (const { line } of route.checkpoints) for (const point of line) bounds.extend(point)
    this.map.fitBounds(bounds, { padding: this.fitPadding(), maxZoom: 11 })
  }

  /** Room for the layer buttons, which cover a corner of the map. */
  private fitPadding() {
    const wide = this.map.getContainer().clientWidth > 700
    return wide ? { top: 50, bottom: 50, left: 200, right: 60 } : 36
  }

  private showRoutes(plan: Plan) {
    this.map.getSource<GeoJSONSource>('routes')!.setData({
      type: 'FeatureCollection',
      features: plan.routes.flatMap((route) =>
        stretches(route).map(({ level, line }) => ({
          type: 'Feature' as const,
          properties: { route: route.id, level },
          geometry: { type: 'LineString' as const, coordinates: line },
        })),
      ),
    })
    this.map.getSource<GeoJSONSource>('checkpoints')!.setData({
      type: 'FeatureCollection',
      features: plan.routes.flatMap((route) =>
        route.checkpoints.map((checkpoint, index) => ({
          type: 'Feature' as const,
          properties: {
            route: route.id,
            index,
            level: checkpoint.level,
            arrival: formatDayTime(checkpoint.eta, plan.time_zone),
          },
          geometry: { type: 'Point' as const, coordinates: checkpoint.location },
        })),
      ),
    })
  }

  private showDestination(plan: Plan) {
    this.destination?.remove()
    const element = document.createElement('div')
    element.className = 'destination'
    element.title = 'Destination'
    this.destination = new Marker({ element })
      .setLngLat(plan.routes[0].checkpoints.at(-1)!.location)
      .addTo(this.map)
  }

  private showTrucks(plan: Plan) {
    for (const { marker } of this.trucks) marker.remove()
    this.trucks = plan.routes.map((route, i) => {
      const element = document.createElement('div')
      element.className = 'truck'
      element.textContent = routeLetter(i)
      const at = truckTracker(route)
      const marker = new Marker({ element }).setLngLat(at(plan.departure)).addTo(this.map)
      return { id: route.id, marker, at }
    })
  }

  /** Draw the chosen route thicker and above the others. */
  setSelected(routeId: string) {
    const { map } = this
    const chosen = (yes: number | string, no: number | string): ExpressionSpecification => [
      'case',
      ['==', ['get', 'route'], routeId],
      yes,
      no,
    ]
    map.setLayoutProperty('route-edges', 'line-sort-key', chosen(1, 0))
    map.setLayoutProperty('route-lines', 'line-sort-key', chosen(1, 0))
    map.setPaintProperty('route-edges', 'line-color', chosen('#1f2a30', '#ffffff'))
    map.setPaintProperty('route-edges', 'line-width', chosen(9, 6))
    map.setPaintProperty('route-lines', 'line-width', chosen(6, 3.5))
    map.setLayoutProperty('checkpoints', 'circle-sort-key', chosen(1, 0))
    // Dots shrink into the line when they would touch each other, or they hide its colours.
    const roomy = zoomWithRoom(this.plan?.interval_mi ?? 25)
    type Size = number | ExpressionSpecification
    const byRoom = (small: Size, full: Size): ExpressionSpecification => [
      'interpolate',
      ['linear'],
      ['zoom'],
      roomy - 1.2,
      small,
      roomy,
      full,
    ]
    map.setPaintProperty('checkpoints', 'circle-radius', byRoom(chosen(2, 1), chosen(5.5, 3)))
    map.setPaintProperty('checkpoints', 'circle-stroke-width', byRoom(0, chosen(2, 1)))
    map.setFilter('arrival-times', ['==', ['get', 'route'], routeId])
    for (const { id, marker } of this.trucks) {
      marker.getElement().classList.toggle('selected', id === routeId)
    }
  }

  setHeat(heat: Heat | null) {
    this.heat = heat
    this.drawHeat()
  }

  setLayer(layer: Layer) {
    this.layer = layer
    this.drawHeat()
  }

  setHour(hour: number) {
    this.hour = hour
    const { plan } = this
    if (!plan) return
    for (const { marker, at } of this.trucks) marker.setLngLat(at(plan.departure + hour * 3600))
    this.drawHeat()
  }

  private drawHeat() {
    if (!this.plan || !this.heat || !this.renderer) return
    this.renderer.draw(this.heat, this.layer, this.plan.departure + this.hour * 3600)
    this.showCanvas()
  }

  /** Play then pause copies the canvas to the map once, instead of on every frame. */
  private showCanvas() {
    const source = this.map.getSource<CanvasSource>('heat')
    source?.play()
    source?.pause()
  }

  openCheckpoint(checkpoint: Checkpoint) {
    if (!this.plan) return
    this.popup?.remove()
    this.popup = new Popup({ offset: 10, maxWidth: '260px' })
      .setLngLat(checkpoint.location)
      .setDOMContent(checkpointCard(checkpoint, this.plan.time_zone))
      .addTo(this.map)
    if (!this.map.getBounds().contains(checkpoint.location)) {
      this.map.easeTo({ center: checkpoint.location })
    }
  }
}

/** Waits for the style. The answer is false when it does not load in time. */
function styleLoads(map: MapLibreMap): Promise<boolean> {
  return new Promise((resolve) => {
    map.once('style.load', () => resolve(true))
    setTimeout(() => resolve(false), STYLE_TIMEOUT_MS)
  })
}

/** The zoom at which checkpoints this many miles apart are 16 pixels apart in the central US. */
function zoomWithRoom(intervalMi: number): number {
  const milesPerPixelAtZoom0 = 37.8
  return Math.log2((16 * milesPerPixelAtZoom0) / intervalMi)
}

function checkpointCard(checkpoint: Checkpoint, timeZone: string): HTMLElement {
  const card = document.createElement('div')
  card.className = 'card'
  const add = (tag: string, text: string) => {
    const element = document.createElement(tag)
    element.textContent = text
    card.append(element)
    return element
  }
  const title = add('strong', LEVEL_LABEL[checkpoint.level])
  const swatch = document.createElement('i')
  swatch.className = `swatch ${checkpoint.level}`
  title.prepend(swatch)
  if (checkpoint.causes.length) title.append(` because of ${checkpoint.causes.join(' and ')}`)
  add('p', `${placeName(checkpoint)}, mile ${Math.round(checkpoint.mile).toLocaleString('en-US')}`)
  add('p', `Arrive ${formatTime(checkpoint.eta, timeZone, true)}`)
  add('p', describeWeather(checkpoint))
  for (const note of checkpointNotes(checkpoint)) add('p', note)
  return card
}
