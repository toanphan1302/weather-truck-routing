import { Component, type ReactNode } from 'react'

/** Keeps the routes and the form usable when the map cannot load or start. */
export class MapBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <p className="map-loading" role="alert">
        The map did not start. Reload the page, or use a browser with WebGL turned on. Your routes
        and checkpoints still show in the list.
      </p>
    )
  }
}
