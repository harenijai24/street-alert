import { useCallback, useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png'
import markerIcon from 'leaflet/dist/images/marker-icon.png'
import markerShadow from 'leaflet/dist/images/marker-shadow.png'
import { MapContainer, Marker, Popup, TileLayer, useMap } from 'react-leaflet'
import { supabase } from '../lib/supabase'

// Leaflet's default icon URL lookup breaks under Vite asset bundling.
delete (L.Icon.Default.prototype as { _getIconUrl?: unknown })._getIconUrl
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
})

const DEFAULT_CENTER: [number, number] = [37.7749, -122.4194]
const DEFAULT_ZOOM = 14
const REPORTS_ERROR_MESSAGE =
  'Unable to load street reports right now. Please try again.'

interface Report {
  id: string | number
  latitude: number
  longitude: number
  obstruction_type: string | null
  severity: string | number | null
}

type SeverityTone = 'high' | 'medium' | 'low' | 'neutral'

const SEVERITY_TONES: Record<string, SeverityTone> = {
  high: 'high',
  critical: 'high',
  severe: 'high',
  major: 'high',
  '3': 'high',
  '4': 'high',
  '5': 'high',
  medium: 'medium',
  moderate: 'medium',
  '2': 'medium',
  low: 'low',
  minor: 'low',
  '1': 'low',
}

const reportIconCache = new Map<string, L.DivIcon>()

/** Parses finite coordinate numbers from numeric or string column values. */
function parseCoordinate(value: unknown): number | null {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : null
  }
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

/** Normalizes raw severity values into a visual tone for map markers and badges. */
function getSeverityTone(severity: Report['severity']): SeverityTone {
  if (severity === null || severity === undefined) {
    return 'neutral'
  }
  return SEVERITY_TONES[String(severity).trim().toLowerCase()] ?? 'neutral'
}

/** Formats snake_case or kebab-case obstruction types for display. */
function formatObstructionType(value: Report['obstruction_type']): string {
  if (!value || !value.trim()) {
    return 'Reported Obstruction'
  }
  return value
    .trim()
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ')
}

/** Formats raw severity values into a readable label. */
function formatSeverity(value: Report['severity']): string {
  if (value === null || value === undefined || String(value).trim() === '') {
    return 'Unknown'
  }
  const text = String(value).trim()
  return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase()
}

/** Returns a cached Leaflet DivIcon styled by severity and obstruction type. */
function getReportMarkerIcon(
  obstructionType: Report['obstruction_type'],
  severity: Report['severity'],
): L.DivIcon {
  const tone = getSeverityTone(severity)
  const formatted = formatObstructionType(obstructionType)
  const firstChar = formatted.charAt(0).toUpperCase()
  const glyph = /^[A-Z0-9]$/.test(firstChar) ? firstChar : '!'
  const cacheKey = `${tone}:${glyph}`

  const cached = reportIconCache.get(cacheKey)
  if (cached) {
    return cached
  }

  const icon = L.divIcon({
    className: 'report-marker-icon',
    html: `<span class="report-pin report-pin--${tone}" aria-hidden="true">${glyph}</span>`,
    iconSize: [30, 30],
    iconAnchor: [15, 15],
    popupAnchor: [0, -16],
  })
  reportIconCache.set(cacheKey, icon)
  return icon
}

/** Fetches street reports from Supabase and filters out invalid coordinates. */
async function fetchValidReports(): Promise<Report[]> {
  const { data, error } = await supabase
    .from('reports')
    .select('id, latitude, longitude, obstruction_type, severity')

  if (error) {
    throw error
  }

  return (data ?? []).reduce<Report[]>((acc, item) => {
    const latitude = parseCoordinate(item.latitude)
    const longitude = parseCoordinate(item.longitude)
    if (latitude !== null && longitude !== null) {
      acc.push({
        id: item.id,
        latitude,
        longitude,
        obstruction_type: item.obstruction_type,
        severity: item.severity,
      })
    }
    return acc
  }, [])
}

interface RecenterMapProps {
  center: [number, number]
}

/** Keeps the Leaflet map centered when geolocation updates after initial mount. */
function RecenterMap({ center }: RecenterMapProps) {
  const map = useMap()

  useEffect(() => {
    map.setView(center, map.getZoom())
  }, [center, map])

  return null
}

/** Full-screen OpenStreetMap view centered on user geolocation with a fixed fallback. */
export function MapView() {
  const [center, setCenter] = useState<[number, number]>(DEFAULT_CENTER)
  const [hasUserLocation, setHasUserLocation] = useState(false)
  const [reports, setReports] = useState<Report[]>([])
  const [isLoadingReports, setIsLoadingReports] = useState(true)
  const [reportsError, setReportsError] = useState<string | null>(null)
  const latestRequestIdRef = useRef(0)

  const startReportsFetch = useCallback(() => {
    const requestId = ++latestRequestIdRef.current

    void fetchValidReports()
      .then((validReports) => {
        if (requestId === latestRequestIdRef.current) {
          setReports(validReports)
          setReportsError(null)
        }
      })
      .catch(() => {
        if (requestId === latestRequestIdRef.current) {
          setReportsError(REPORTS_ERROR_MESSAGE)
        }
      })
      .finally(() => {
        if (requestId === latestRequestIdRef.current) {
          setIsLoadingReports(false)
        }
      })
  }, [])

  const handleRetry = useCallback(() => {
    setIsLoadingReports(true)
    setReportsError(null)
    startReportsFetch()
  }, [startReportsFetch])

  useEffect(() => {
    if (!('geolocation' in navigator)) {
      return
    }

    navigator.geolocation.getCurrentPosition(
      (position) => {
        setCenter([position.coords.latitude, position.coords.longitude])
        setHasUserLocation(true)
      },
      () => {
        setCenter(DEFAULT_CENTER)
        setHasUserLocation(false)
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
      },
    )
  }, [])

  useEffect(() => {
    startReportsFetch()

    return () => {
      latestRequestIdRef.current += 1
    }
  }, [startReportsFetch])

  return (
    <div className="map-wrapper">
      {isLoadingReports && (
        <div
          className="map-status map-status--loading"
          role="status"
          aria-live="polite"
        >
          Loading street reports…
        </div>
      )}

      {reportsError && (
        <div className="map-status map-status--error" role="alert">
          <span>{reportsError}</span>
          <button
            type="button"
            className="map-status-retry"
            onClick={handleRetry}
          >
            Retry
          </button>
        </div>
      )}

      <MapContainer center={center} zoom={DEFAULT_ZOOM} scrollWheelZoom>
        <RecenterMap center={center} />
        <TileLayer
          attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
          url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
        />
        <Marker position={center}>
          <Popup>
            {hasUserLocation ? 'Your current location' : 'Default map center'}
          </Popup>
        </Marker>
        {reports.map((report) => {
          const obstructionLabel = formatObstructionType(report.obstruction_type)
          const severityLabel = formatSeverity(report.severity)
          const severityTone = getSeverityTone(report.severity)

          return (
            <Marker
              key={report.id}
              position={[report.latitude, report.longitude]}
              icon={getReportMarkerIcon(report.obstruction_type, report.severity)}
              title={`${obstructionLabel} (${severityLabel} severity)`}
              alt={`${obstructionLabel} (${severityLabel} severity)`}
            >
              <Popup>
                <div className="report-popup">
                  <div className="report-popup-title">{obstructionLabel}</div>
                  <div className="report-popup-meta">
                    Severity:{' '}
                    <span
                      className={`severity-badge severity-badge--${severityTone}`}
                    >
                      {severityLabel}
                    </span>
                  </div>
                </div>
              </Popup>
            </Marker>
          )
        })}
      </MapContainer>
    </div>
  )
}
