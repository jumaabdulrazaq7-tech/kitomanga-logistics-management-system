import type { ShareableDocument } from './documentShare'

/** Builds each document in turn (the PDF builders share one canvas/logo cache, so not in parallel). */
export async function buildDocuments(documents: ShareableDocument[], onProgress?: (done: number, total: number) => void): Promise<Blob[]> {
  const blobs: Blob[] = []
  for (const [index, document] of documents.entries()) {
    onProgress?.(index, documents.length)
    blobs.push(await document.build())
  }
  onProgress?.(documents.length, documents.length)
  return blobs
}

/** Puts several PDFs one after the other in a single PDF. Each page keeps its own size (labels stay label-sized). */
export async function mergePdfs(blobs: Blob[]): Promise<Blob> {
  const { PDFDocument } = await import('pdf-lib') // loaded only when someone joins documents
  const merged = await PDFDocument.create()
  for (const blob of blobs) {
    const source = await PDFDocument.load(await blob.arrayBuffer(), { ignoreEncryption: true })
    const pages = await merged.copyPages(source, source.getPageIndices())
    pages.forEach(page => merged.addPage(page))
  }
  const bytes = await merged.save()
  return new Blob([bytes as BlobPart], { type: 'application/pdf' })
}

export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = fileName
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}

/** Whether this phone/browser can hand PDF files straight to WhatsApp or another app (Web Share API with files). */
export function canShareFiles(): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.canShare !== 'function' || typeof File === 'undefined') return false
  try {
    return navigator.canShare({ files: [new File([new Uint8Array(1)], 'test.pdf', { type: 'application/pdf' })] })
  } catch {
    return false
  }
}

/** Opens the phone's share sheet with the PDFs attached. Resolves false when the user cancels. */
export async function shareFiles(documents: ShareableDocument[], blobs: Blob[], text: string): Promise<boolean> {
  const files = blobs.map((blob, index) => new File([blob], documents[index].fileName, { type: 'application/pdf' }))
  try {
    await navigator.share({ files, text })
    return true
  } catch (error) {
    if (error instanceof DOMException && error.name === 'AbortError') return false
    throw error
  }
}
