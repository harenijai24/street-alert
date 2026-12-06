import { useCallback, useEffect, useState } from 'react'
import type { Session } from '@supabase/supabase-js'
import { MapView } from './components/MapView'
import { ReportView } from './components/ReportView'
import { ensureAuthenticatedSession, getAuthErrorMessage } from './lib/auth'
import { supabase } from './lib/supabase'

type View = 'map' | 'report' | 'about'

function App() {
  const [view, setView] = useState<View>('map')
  const [authError, setAuthError] = useState<string | null>(null)
  const [isAuthenticating, setIsAuthenticating] = useState(true)

  const handleEnsureSession = useCallback(async (): Promise<Session> => {
    setIsAuthenticating(true)
    try {
      const session = await ensureAuthenticatedSession()
      setAuthError(null)
      return session
    } catch (error) {
      const message = getAuthErrorMessage(error)
      setAuthError(message)
      throw error
    } finally {
      setIsAuthenticating(false)
    }
  }, [])

  useEffect(() => {
    let isActive = true

    void ensureAuthenticatedSession()
      .then(() => {
        if (isActive) {
          setAuthError(null)
        }
      })
      .catch((error: unknown) => {
        if (isActive) {
          setAuthError(getAuthErrorMessage(error))
        }
      })
      .finally(() => {
        if (isActive) {
          setIsAuthenticating(false)
        }
      })

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((_event, session) => {
      if (!isActive) {
        return
      }
      if (session?.user) {
        setAuthError(null)
      }
    })

    return () => {
      isActive = false
      subscription.unsubscribe()
    }
  }, [])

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

      {authError && view !== 'report' && (
        <div className="auth-banner" role="alert">
          <span>{authError}</span>
          <button
            type="button"
            className="auth-banner-retry"
            onClick={() => {
              void handleEnsureSession().catch(() => undefined)
            }}
            disabled={isAuthenticating}
          >
            {isAuthenticating ? 'Retrying…' : 'Retry'}
          </button>
        </div>
      )}

      <main className="app-content">
        {view === 'map' && <MapView />}

        {view === 'report' && (
          <ReportView
            authError={authError}
            isAuthenticating={isAuthenticating}
            onEnsureSession={handleEnsureSession}
            onReportSubmitted={() => setView('map')}
          />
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
