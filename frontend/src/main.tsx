import '@fontsource-variable/overpass/wght.css'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { LEVEL_COLOR } from './risk'
import './styles.css'

// The risk colours live in risk.ts, because the canvas and the map need them too.
for (const [level, color] of Object.entries(LEVEL_COLOR)) {
  document.documentElement.style.setProperty(`--${level}`, color)
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
