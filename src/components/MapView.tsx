import { useEffect, useState } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import markerIcon2x from 'leaflet/dist/images/marker-icon-2x.png'
import markerIcon from 'leaflet/dist/images/marker-icon.png'
import markerShadow from 'leaflet/dist/images/marker-shadow.png'
import { MapContainer, Marker, Popup, TileLayer, useMap } from 'react-leaflet'

// Leaflet's default icon URL lookup breaks under Vite asset bundling.
delete (L.Icon.Default.prototype as { _getIconUrl?: unknown })._getIconUrl
L.Icon.Default.mergeOptions({
  iconRetinaUrl: markerIcon2x,
  iconUrl: markerIcon,
  shadowUrl: markerShadow,
})

const DEFAULT_CENTER: [number, number] = [37.7749, -122.4194]
const DEFAULT_ZOOM = 14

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

  return (
    <div className="map-wrapper">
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
      </MapContainer>
    </div>
  )
}
