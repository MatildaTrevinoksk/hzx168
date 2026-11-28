function newFileName(original: string, ext: string) {
  const base = original.replace(/\.[^.]+$/, '') || 'image'
  return `${base}${ext}`
}

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file)
    const image = new Image()
    image.onload = () => {
      URL.revokeObjectURL(url)
      resolve(image)
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('无法读取图片'))
    }
    image.src = url
  })
}

function canvasHasAlpha(ctx: CanvasRenderingContext2D, width: number, height: number) {
  const step = Math.max(1, Math.floor(Math.max(width, height) / 200))
  const { data } = ctx.getImageData(0, 0, width, height)
  const row = width * 4
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (data[y * row + x * 4 + 3] < 250) return true
    }
  }
  return false
}

function canvasToFile(canvas: HTMLCanvasElement, type: string, quality: number, name: string): Promise<File> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('图片压缩失败'))
          return
        }
        resolve(new File([blob], name, { type: blob.type || type, lastModified: Date.now() }))
      },
      type,
      quality,
    )
  })
}

export async function compressImage(file: File, options?: { maxEdge?: number; quality?: number }): Promise<File> {
  if (!file.type.startsWith('image/') || /gif|svg\+xml|heic|heif/i.test(file.type)) return file

  const maxEdge = options?.maxEdge ?? 1280
  const quality = options?.quality ?? 0.82

  let image: HTMLImageElement
  try {
    image = await loadImage(file)
  } catch {
    return file
  }

  const width = image.naturalWidth || image.width
  const height = image.naturalHeight || image.height
  if (!width || !height) return file

  const scale = Math.min(1, maxEdge / Math.max(width, height))
  const nextWidth = Math.max(1, Math.round(width * scale))
  const nextHeight = Math.max(1, Math.round(height * scale))
  const bloated = file.size > 200 * 1024
  if (scale === 1 && !bloated) return file

  const canvas = document.createElement('canvas')
  canvas.width = nextWidth
  canvas.height = nextHeight
  const ctx = canvas.getContext('2d', { alpha: true })
  if (!ctx) return file
  ctx.drawImage(image, 0, 0, nextWidth, nextHeight)

  const keepPng = /png$/i.test(file.type) && canvasHasAlpha(ctx, nextWidth, nextHeight)
  const type = keepPng ? 'image/png' : 'image/jpeg'
  const ext = keepPng ? '.png' : '.jpg'
  try {
    const compressed = await canvasToFile(canvas, type, keepPng ? 0.92 : quality, newFileName(file.name, ext))
    if (compressed.size > 0 && compressed.size < file.size) return compressed
  } catch {
    return file
  }
  return file
}
