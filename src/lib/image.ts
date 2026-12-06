const DEFAULT_MAX_SIDE_PX = 1280
const DEFAULT_JPEG_QUALITY = 0.7

/** Generates a UUID v4 string for storage object names. */
export function createPhotoId(): string {
  if (typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }

  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  bytes[6] = (bytes[6] & 0x0f) | 0x40
  bytes[8] = (bytes[8] & 0x3f) | 0x80

  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
}

/** Loads an image File into an HTMLImageElement for canvas processing. */
function loadImageFromFile(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const objectUrl = URL.createObjectURL(file)
    const img = new Image()

    img.onload = () => {
      URL.revokeObjectURL(objectUrl)
      resolve(img)
    }

    img.onerror = () => {
      URL.revokeObjectURL(objectUrl)
      reject(new Error('Unable to read the selected image file.'))
    }

    img.src = objectUrl
  })
}

/**
 * Resizes an image file so its longest side is at most maxSidePx and encodes it
 * as a JPEG Blob at the target quality.
 */
export async function processReportPhoto(
  file: File,
  maxSidePx = DEFAULT_MAX_SIDE_PX,
  quality = DEFAULT_JPEG_QUALITY,
): Promise<Blob> {
  const img = await loadImageFromFile(file)
  const sourceWidth = img.naturalWidth || img.width
  const sourceHeight = img.naturalHeight || img.height

  if (sourceWidth <= 0 || sourceHeight <= 0) {
    throw new Error('Selected image has invalid dimensions.')
  }

  const longestSide = Math.max(sourceWidth, sourceHeight)
  const scale = longestSide > maxSidePx ? maxSidePx / longestSide : 1
  const targetWidth = Math.max(1, Math.round(sourceWidth * scale))
  const targetHeight = Math.max(1, Math.round(sourceHeight * scale))

  const canvas = document.createElement('canvas')
  canvas.width = targetWidth
  canvas.height = targetHeight

  const context = canvas.getContext('2d')
  if (!context) {
    throw new Error('Unable to initialize image compression canvas.')
  }

  // Fill white behind images with alpha channels before encoding to JPEG.
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, targetWidth, targetHeight)
  context.drawImage(img, 0, 0, targetWidth, targetHeight)

  const blob = await new Promise<Blob | null>((resolve) => {
    canvas.toBlob(resolve, 'image/jpeg', quality)
  })

  if (!blob) {
    throw new Error('Unable to compress the selected photo as JPEG.')
  }

  return blob
}
