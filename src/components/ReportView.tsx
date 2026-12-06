
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type FormEvent,
} from 'react'
import type { Session } from '@supabase/supabase-js'
import { getAuthErrorMessage } from '../lib/auth'
import { createPhotoId, processReportPhoto } from '../lib/image'
import { supabase } from '../lib/supabase'

const REPORT_PHOTOS_BUCKET = 'report-photos'
const SIGNED_URL_EXPIRES_IN_SECONDS = 60 * 60 * 24 * 7
const SUCCESS_REDIRECT_DELAY_MS = 1200

export type ReportCategory =
  | 'waterlogging'
  | 'fallen_tree'
  | 'dug_up_road'
  | 'blocked_lane'
  | 'other'

const REPORT_CATEGORIES: ReadonlyArray<{
  value: ReportCategory
  label: string
}> = [
  { value: 'waterlogging', label: 'Waterlogging' },
  { value: 'fallen_tree', label: 'Fallen Tree' },
  { value: 'dug_up_road', label: 'Dug-up Road' },
  { value: 'blocked_lane', label: 'Blocked Lane' },
  { value: 'other', label: 'Other' },
]

interface LocationFix {
  lat: number
  lng: number
  accuracy: number
}

interface ReportViewProps {
  authError: string | null
  isAuthenticating: boolean
  onEnsureSession: () => Promise<Session>
  onReportSubmitted: () => void
}

function formatGeolocationError(error: GeolocationPositionError): string {
  switch (error.code) {
    case error.PERMISSION_DENIED:
      return 'Location permission was denied. Please allow location access and tap Retry.'
    case error.POSITION_UNAVAILABLE:
      return 'Your current location is unavailable. Please check GPS settings and tap Retry.'
    case error.TIMEOUT:
      return 'Location request timed out. Please move to a clearer spot and tap Retry.'
    default:
      return 'Unable to determine your location. Please tap Retry.'
  }
}

async function uploadReportPhoto(
  file: File,
  userId: string,
): Promise<string> {
  const jpegBlob = await processReportPhoto(file)
  const filePath = `${userId}/${createPhotoId()}.jpg`

  const { error: uploadError } = await supabase.storage
    .from(REPORT_PHOTOS_BUCKET)
    .upload(filePath, jpegBlob, {
      contentType: 'image/jpeg',
      upsert: false,
    })

  if (uploadError) {
    throw new Error(`Photo upload failed: ${uploadError.message}`)
  }

  const { data: signedData, error: signedError } = await supabase.storage
    .from(REPORT_PHOTOS_BUCKET)
    .createSignedUrl(filePath, SIGNED_URL_EXPIRES_IN_SECONDS)

  if (signedError || !signedData?.signedUrl) {
    throw new Error(
      `Photo uploaded, but failed to generate a signed URL: ${
        signedError?.message ?? 'Missing signed URL.'
      }`,
    )
  }

  return signedData.signedUrl
}

export function ReportView({
  authError,
  isAuthenticating,
  onEnsureSession,
  onReportSubmitted,
}: ReportViewProps) {
  const [selectedCategory, setSelectedCategory] =
    useState<ReportCategory | null>(null)
  const [photoFile, setPhotoFile] = useState<File | null>(null)
  const [photoPreviewUrl, setPhotoPreviewUrl] = useState<string | null>(null)
  const [location, setLocation] = useState<LocationFix | null>(null)
  const [isLocating, setIsLocating] = useState(
    () => 'geolocation' in navigator,
  )
  const [locationError, setLocationError] = useState<string | null>(() =>
    'geolocation' in navigator
      ? null
      : 'Geolocation is not supported by this browser. Unable to submit a report.',
  )
  const [isSubmitting, setIsSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string | null>(null)
  const [submitSuccess, setSubmitSuccess] = useState<string | null>(null)

  const fileInputRef = useRef<HTMLInputElement>(null)
  const locationRequestIdRef = useRef(0)
  const submittingRef = useRef(false)
  const redirectTimerRef = useRef<number | null>(null)

  const startLocationRequest = useCallback(() => {
    if (!('geolocation' in navigator)) return

    const requestId = ++locationRequestIdRef.current

    navigator.geolocation.getCurrentPosition(
      (position) => {
        if (requestId !== locationRequestIdRef.current) return

        setLocation({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
          accuracy: position.coords.accuracy,
        })
        setLocationError(null)
        setIsLocating(false)
      },
      (error) => {
        if (requestId !== locationRequestIdRef.current) return

        setLocation(null)
        setLocationError(formatGeolocationError(error))
        setIsLocating(false)
      },
      {
        enableHighAccuracy: true,
        timeout: 10000,
      },
    )
  }, [])

  const handleRetryLocation = useCallback(() => {
    if (!('geolocation' in navigator)) {
      setLocation(null)
      setIsLocating(false)
      setLocationError(
        'Geolocation is not supported by this browser. Unable to submit a report.',
      )
      return
    }

    setLocation(null)
    setLocationError(null)
    setIsLocating(true)
    startLocationRequest()
  }, [startLocationRequest])

  useEffect(() => {
    startLocationRequest()

    return () => {
      locationRequestIdRef.current += 1
      if (redirectTimerRef.current !== null) {
        window.clearTimeout(redirectTimerRef.current)
      }
    }
  }, [startLocationRequest])

  useEffect(() => {
    return () => {
      if (photoPreviewUrl) {
        URL.revokeObjectURL(photoPreviewUrl)
      }
    }
  }, [photoPreviewUrl])

  const clearPhoto = useCallback(() => {
    setPhotoFile(null)
    setPhotoPreviewUrl(null)

    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }, [])

  const handlePhotoChange = (event: ChangeEvent<HTMLInputElement>) => {
    const nextFile = event.target.files?.[0] ?? null

    setSubmitError(null)
    setSubmitSuccess(null)

    if (!nextFile) {
      clearPhoto()
      return
    }

    setPhotoFile(nextFile)
    setPhotoPreviewUrl(URL.createObjectURL(nextFile))
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()

    if (submittingRef.current || !selectedCategory || !location) {
      return
    }

    submittingRef.current = true
    setIsSubmitting(true)
    setSubmitError(null)
    setSubmitSuccess(null)

    try {
      const session = await onEnsureSession()

      let photoUrl: string | null = null

      if (photoFile) {
        photoUrl = await uploadReportPhoto(photoFile, session.user.id)
      }

      // Save the report and retrieve its ID.
      const { data: insertedReport, error: insertError } = await supabase
        .from('reports')
        .insert({
          reporter_id: session.user.id,
          lat: location.lat,
          lng: location.lng,
          category: selectedCategory,
          photo_url: photoUrl,
        })
        .select('id')
        .single()

      if (insertError || !insertedReport) {
        throw new Error(
          `Failed to save report: ${insertError?.message ?? 'No report ID returned.'}`,
        )
      }

      // Automatically analyze the uploaded photo using Gemini.
      if (photoUrl) {
        const { data: analysisData, error: analysisError } =
          await supabase.functions.invoke('analyze-report', {
            body: {
              report_id: insertedReport.id,
            },
          })

        if (analysisError) {
          console.error('AI analysis failed:', analysisError)
          setSubmitSuccess(
            'Report submitted! AI analysis could not be completed. You can still view your report on the map.',
          )
        } else if (analysisData?.success) {
          setSubmitSuccess(
            'Report submitted and AI analysis completed! Switching to the map…',
          )
        } else {
          console.error('Unexpected AI response:', analysisData)
          setSubmitSuccess(
            'Report submitted! AI analysis did not return a result. You can still view your report on the map.',
          )
        }
      } else {
        setSubmitSuccess(
          'Report submitted! Add a photo next time to enable AI analysis. Switching to the map…',
        )
      }

      setSelectedCategory(null)
      clearPhoto()

      redirectTimerRef.current = window.setTimeout(() => {
        onReportSubmitted()
      }, SUCCESS_REDIRECT_DELAY_MS)
    } catch (error) {
      setSubmitError(getAuthErrorMessage(error))
    } finally {
      submittingRef.current = false
      setIsSubmitting(false)
    }
  }

  const isSubmitDisabled =
    selectedCategory === null || location === null || isSubmitting

  return (
    <section className="report-view" aria-labelledby="report-heading">
      <div className="report-container">
        <header className="report-header">
          <h1 id="report-heading">Report an Obstruction</h1>
          <p className="report-subtitle">
            Select the issue type, confirm your location, and optionally attach
            a photo.
          </p>
        </header>

        {authError && (
          <div className="report-alert report-alert--error" role="alert">
            <span>{authError}</span>
            <button
              type="button"
              className="report-inline-button"
              onClick={() => {
                void onEnsureSession().catch(() => undefined)
              }}
              disabled={isAuthenticating || isSubmitting}
            >
              {isAuthenticating ? 'Retrying…' : 'Retry Sign-In'}
            </button>
          </div>
        )}

        <form className="report-form" onSubmit={handleSubmit} noValidate>
          <fieldset className="report-section" disabled={isSubmitting}>
            <legend className="report-section-title">Category</legend>
            <div
              className="category-grid"
              role="group"
              aria-label="Obstruction category"
            >
              {REPORT_CATEGORIES.map((category) => {
                const isSelected = selectedCategory === category.value

                return (
                  <button
                    key={category.value}
                    type="button"
                    className={`category-button${isSelected ? ' selected' : ''}`}
                    aria-pressed={isSelected}
                    onClick={() => {
                      setSelectedCategory(category.value)
                      setSubmitError(null)
                      setSubmitSuccess(null)
                    }}
                  >
                    {category.label}
                  </button>
                )
              })}
            </div>
          </fieldset>

          <section className="report-section" aria-labelledby="photo-heading">
            <h2 id="photo-heading" className="report-section-title">
              Photo (optional)
            </h2>

            <input
              ref={fileInputRef}
              id="report-photo-input"
              className="report-file-input"
              type="file"
              accept="image/*"
              capture="environment"
              onChange={handlePhotoChange}
              disabled={isSubmitting}
            />

            <div className="photo-actions">
              <label
                htmlFor="report-photo-input"
                className={`photo-picker-button${isSubmitting ? ' disabled' : ''}`}
              >
                {photoFile ? 'Change Photo' : 'Take or Choose Photo'}
              </label>

              {photoFile && (
                <button
                  type="button"
                  className="photo-remove-button"
                  onClick={clearPhoto}
                  disabled={isSubmitting}
                >
                  Remove
                </button>
              )}
            </div>

            {photoPreviewUrl && (
              <div className="photo-preview-wrapper">
                <img
                  src={photoPreviewUrl}
                  alt="Selected street obstruction preview"
                  className="photo-preview"
                />
              </div>
            )}
          </section>

          <section className="report-section" aria-labelledby="location-heading">
            <div className="location-header">
              <h2 id="location-heading" className="report-section-title">
                Location
              </h2>

              <button
                type="button"
                className="location-retry-button"
                onClick={handleRetryLocation}
                disabled={isLocating || isSubmitting}
              >
                {isLocating ? 'Locating…' : 'Retry'}
              </button>
            </div>

            {isLocating && (
              <p className="location-status" role="status" aria-live="polite">
                Getting your GPS location…
              </p>
            )}

            {locationError && (
              <div className="report-alert report-alert--error" role="alert">
                <span>{locationError}</span>
                <button
                  type="button"
                  className="report-inline-button"
                  onClick={handleRetryLocation}
                  disabled={isSubmitting}
                >
                  Retry
                </button>
              </div>
            )}

            {location && !locationError && (
              <dl className="location-details">
                <div className="location-detail-item">
                  <dt>Latitude</dt>
                  <dd>{location.lat.toFixed(6)}</dd>
                </div>

                <div className="location-detail-item">
                  <dt>Longitude</dt>
                  <dd>{location.lng.toFixed(6)}</dd>
                </div>

                <div className="location-detail-item">
                  <dt>Accuracy</dt>
                  <dd>±{Math.round(location.accuracy)} m</dd>
                </div>
              </dl>
            )}
          </section>

          {submitError && (
            <div className="report-alert report-alert--error" role="alert">
              <span>{submitError}</span>
            </div>
          )}

          {submitSuccess && (
            <div className="report-alert report-alert--success" role="status">
              <span>{submitSuccess}</span>
            </div>
          )}

          <button
            type="submit"
            className="submit-button"
            disabled={isSubmitDisabled}
            aria-busy={isSubmitting}
          >
            {isSubmitting ? 'Submitting Report…' : 'Submit Report'}
          </button>
        </form>
      </div>
    </section>
  )
}
