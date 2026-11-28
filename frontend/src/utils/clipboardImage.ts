export function imageFileFromClipboard(event: ClipboardEvent): File | null {
  return imageFilesFromDataTransfer(event.clipboardData)[0] || null
}

export function imageFilesFromDataTransfer(data: DataTransfer | null | undefined): File[] {
  if (!data) return []
  const files: File[] = []
  for (const file of Array.from(data.files || [])) {
    if (file.type.startsWith('image/')) files.push(namedImage(file))
  }
  if (files.length) return files
  for (const item of Array.from(data.items || [])) {
    if (!item.type.startsWith('image/')) continue
    const file = item.getAsFile()
    if (file) files.push(namedImage(file))
  }
  return files
}

export function isFileDrag(event: DragEvent) {
  return Array.from(event.dataTransfer?.types || []).includes('Files')
}

function namedImage(file: File) {
  if (file.name && file.name !== 'image.png' && file.name !== 'blob') return file
  const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg')
  return new File([file], `图片-${Date.now()}.${ext}`, { type: file.type || 'image/png' })
}
