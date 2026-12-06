
import { useCallback, useEffect, useRef, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png'
import markerIcon from 'leaflet/dist/images/marker-icon.png'
import markerShadow from 'leaflet/dist/images/marker-shadow.png'
import { MapContainer, Marker, Popup, TileLayer, useMap } from 'react-leaflet'
import { supabase } from '../lib/supabase'
import { ReportVotes } from './ReportVotes'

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

const VISIBLE_STATUSES = ['pending', 'active', 'unverified']

interface Report {
  id: string
  latitude: number
  longitude: number
  obstruction_type: string
  severity: string | null
  status: string
  ai_is_obstruction: boolean | null
  ai_type: string | null
  ai_confidence: number | null
  ai_notes: string | null
  photo_url: string | null
}

interface DatabaseReport {
  id: string
  lat: number
  lng: number
  category: string
  ai_severity: string | null
  status: string
  ai_is_obstruction: boolean | null
  ai_type: string | null
  ai_confidence: number | null
  ai_notes: string | null
  photo_url: string | null
}

type SeverityTone = 'high' | 'medium' | 'low' | 'neutral'

const SEVERITY_TONES: Record<string, SeverityTone> = {
  high: 'high',
  critical: 'high',
  severe: 'high',
  major: 'high',
  blocked: 'high',
  '3': 'high',
  '4': 'high',
  '5': 'high',
  medium: 'medium',
  moderate: 'medium',
  partial: 'medium',
  '2': 'medium',
  low: 'low',
  minor: 'low',
  passable: 'low',
  '1': 'low',
}

const reportIconCache = new Map<string, L.DivIcon>()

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

function convertReport(item: DatabaseReport): Report | null {
  const latitude = parseCoordinate(item.lat)
  const longitude = parseCoordinate(item.lng)

  if (latitude === null || longitude === null) {
    return null
  }

  return {
    id: item.id,
    latitude,
    longitude,
    obstruction_type: item.category,
    severity: item.ai_severity,
    status: item.status,
    ai_is_obstruction: item.ai_is_obstruction,
    ai_type: item.ai_type,
    ai_confidence: item.ai_confidence,
    ai_notes: item.ai_notes,
    photo_url: item.photo_url,
  }
}

function getSeverityTone(severity: Report['severity']): SeverityTone {
  if (!severity) return 'neutral'
  return SEVERITY_TONES[String(severity).trim().toLowerCase()] ?? 'neutral'
}

function formatObstructionType(value: string): string {
  if (!value || !value.trim()) return 'Reported Obstruction'

  return value
    .trim()
    .split(/[\s_-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1).toLowerCase())
    .join(' ')
}

function formatSeverity(value: Report['severity']): string {
  if (!value) return 'Awaiting AI check'

  const text = String(value).trim()
  return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase()
}

function getReportMarkerIcon(
  obstructionType: string,
  severity: Report['severity'],
): L.DivIcon {
  const tone = getSeverityTone(severity)
  const formatted = formatObstructionType(obstructionType)
  const firstChar = formatted.charAt(0).toUpperCase()
  const glyph = /^[A-Z0-9]$/.test(firstChar) ? firstChar : '!'
  const cacheKey = `${tone}:${glyph}`

  const cached = reportIconCache.get(cacheKey)
  if (cached) return cached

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

async function fetchValidReports(): Promise<Report[]> {
  const { data, error } = await supabase
    .from('reports')
    .select(
      'id, lat, lng, category, ai_severity, status, ai_is_obstruction, ai_type, ai_confidence, ai_notes, photo_url',
    )
    .in('status', VISIBLE_STATUSES)

  if (error) throw error

  return (data ?? [])
    .map((item) => convertReport(item as DatabaseReport))
    .filter((item): item is Report => item !== null)
}

interface RecenterMapProps {
  center: [number, number]
}

function RecenterMap({ center }: RecenterMapProps) {
  const map = useMap()

  useEffect(() => {
    map.setView(center, map.getZoom())
  }, [center, map])

  return null
}

function getAiResult(report: Report): string {
  if (report.ai_is_obstruction === true) return 'Obstruction detected'
  if (report.ai_is_obstruction === false) return 'No obstruction detected'
  return 'Awaiting AI analysis'
}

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
      .catch((error: unknown) => {
        console.error('Unable to fetch reports:', error)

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
    if (!('geolocation' in navigator)) return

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

  useEffect(() => {
    const channel = supabase
      .channel('live-street-reports')
      .on(
        'postgres_changes',
        {
          event: '*',
          schema: 'public',
          table: 'reports',
        },
        (payload) => {
          if (payload.eventType === 'DELETE') {
            const deletedId = (payload.old as { id?: string }).id

            if (deletedId) {
              setReports((previous) =>
                previous.filter((report) => report.id !== deletedId),
              )
            }

            return
          }

          const report = convertReport(payload.new as DatabaseReport)

          if (!report) return

          setReports((previous) => {
            const remaining = previous.filter(
              (item) => item.id !== report.id,
            )

            if (!VISIBLE_STATUSES.includes(report.status)) {
              return remaining
            }

            return [report, ...remaining]
          })
        },
      )
      .subscribe((status, error) => {
        if (error) {
          console.error('Realtime subscription error:', error)
        }

        if (status === 'SUBSCRIBED') {
          console.log('Live street reports connected!')
        }
      })

    return () => {
      void supabase.removeChannel(channel)
    }
  }, [])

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
          const obstructionLabel = formatObstructionType(
            report.ai_type || report.obstruction_type,
          )
          const severityLabel = formatSeverity(report.severity)
          const severityTone = getSeverityTone(report.severity)
          const confidence =
            typeof report.ai_confidence === 'number' &&
            Number.isFinite(report.ai_confidence)
              ? `${Math.round(report.ai_confidence * 100)}%`
              : null

          return (
            <Marker
              key={report.id}
              position={[report.latitude, report.longitude]}
              icon={getReportMarkerIcon(
                report.obstruction_type,
                report.severity,
              )}
              title={`${obstructionLabel} (${severityLabel})`}
              alt={`${obstructionLabel} (${severityLabel})`}
            >
              <Popup>
                <div className="report-popup">
                  <div className="report-popup-title">
                    {formatObstructionType(report.obstruction_type)}
                  </div>

                  {report.photo_url && (
                    <img
                      src={report.photo_url}
                      alt="User-submitted road report"
                      style={{
                        width: '100%',
                        maxWidth: '220px',
                        maxHeight: '140px',
                        objectFit: 'cover',
                        borderRadius: '8px',
                        marginTop: '8px',
                      }}
                    />
                  )}

                  <div className="report-popup-meta">
                    AI result: <strong>{getAiResult(report)}</strong>
                  </div>

                  {report.ai_type && report.ai_is_obstruction === true && (
                    <div className="report-popup-meta">
                      Detected type: {formatObstructionType(report.ai_type)}
                    </div>
                  )}

                  <div className="report-popup-meta">
                    Severity:{' '}
                    <span
                      className={`severity-badge severity-badge--${severityTone}`}
                    >
                      {severityLabel}
                    </span>
                  </div>

                  {confidence && (
                    <div className="report-popup-meta">
                      AI confidence: {confidence}
                    </div>
                  )}

                  {report.ai_notes && (
                    <p className="report-popup-meta">
                      {report.ai_notes}
                    </p>
                  )}

                  <ReportVotes reportId={report.id} />
                </div>
              </Popup>
            </Marker>
          )
        })}
      </MapContainer>
    </div>
  )
}
