import { LAYERS, type Layer, LEVEL_LABEL, RISK_LEVELS } from './risk'

interface Props {
  layer: Layer
  loading: boolean
  onLayer: (layer: Layer) => void
}

/** Chooses what the heatmap shows, and explains its colours. */
export function LayerPicker({ layer, loading, onLayer }: Props) {
  return (
    <div className="layers">
      <fieldset className="choices">
        <legend className="visually-hidden">Heatmap</legend>
        {(Object.keys(LAYERS) as Layer[]).map((name) => (
          <label key={name}>
            <input
              type="radio"
              name="layer"
              checked={layer === name}
              onChange={() => onLayer(name)}
            />
            <span>{LAYERS[name].label}</span>
          </label>
        ))}
      </fieldset>
      <ul className="legend">
        {RISK_LEVELS.map((level, band) => (
          <li key={level}>
            <i className={`swatch ${level}`} />
            <span>{LEVEL_LABEL[level]}</span>
            <span className="limit">{limitText(layer, band)}</span>
          </li>
        ))}
      </ul>
      <p className="small" role="status">
        {loading
          ? 'Loading 48 hours of weather…'
          : LAYERS[layer].unit && `in ${LAYERS[layer].unit}`}
      </p>
    </div>
  )
}

function limitText(layer: Layer, band: number): string {
  if (layer === 'risk') return ''
  const { limits } = LAYERS[layer]
  if (band === 0) return `under ${limits[0]}`
  // The brief sets No Travel at 55 mph and up, but only above 1 inch of rain or 3 of snow.
  if (band === limits.length && layer !== 'wind') return `over ${limits[band - 1]}`
  return `${limits[band - 1]}+`
}
