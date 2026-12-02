import { useState } from 'react'
import { MapView } from './components/MapView'

type View = 'map' | 'report' | 'about'

function App() {
  const [view, setView] = useState<View>('map')

  return (
    <div className="app-shell">
      <button
        type="button"
        className={`about-button${view === 'about' ? ' active' : ''}`}
        onClick={() => setView('about')}
        aria-current={view === 'about' ? 'page' : undefined}
      >
        About
      </button>

      <main className="app-content">
        {view === 'map' && <MapView />}

        {view === 'report' && (
          <section className="placeholder-view" aria-labelledby="report-heading">
            <h1 id="report-heading">Report</h1>
            <p>Street alert reporting will be available here soon.</p>
          </section>
        )}

        {view === 'about' && (
          <section className="placeholder-view" aria-labelledby="about-heading">
            <h1 id="about-heading">About Street Alert</h1>
            <p>
              Street Alert helps people view and report street-level issues in
              their neighborhood.
            </p>
          </section>
        )}
      </main>

      <nav className="bottom-nav" aria-label="Primary navigation">
        <button
          type="button"
          className={`bottom-nav-button${view === 'map' ? ' active' : ''}`}
          onClick={() => setView('map')}
          aria-current={view === 'map' ? 'page' : undefined}
        >
          Map
        </button>
        <button
          type="button"
          className={`bottom-nav-button${view === 'report' ? ' active' : ''}`}
          onClick={() => setView('report')}
          aria-current={view === 'report' ? 'page' : undefined}
        >
          Report
        </button>
      </nav>
    </div>
  )
}

export default App
