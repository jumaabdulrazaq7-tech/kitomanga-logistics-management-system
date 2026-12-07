// Turns label images into ESC/POS commands for receipt-style thermal
// printers (Xprinter and similar, 203 dpi = 8 dots per mm). The Windows app
// sends these bytes to the printer as a RAW job, so labels print at their
// exact size without the print dialog, page sizes or driver scaling.

export const DOTS_PER_MM = 8
/** 80mm printers reach about 72mm of the roll: 576 dots. */
export const MAX_PRINT_WIDTH_DOTS = 576

export interface MonoBitmap {
  /** Width in dots, a multiple of 8. */
  width: number
  height: number
  /** Row-major, 1 bit per dot, most significant bit first; 1 = black. */
  data: Uint8Array
}

/** Converts RGBA pixels to a 1-bit bitmap (dark pixels print black). */
export function toMonoBitmap(rgba: Uint8ClampedArray, width: number, height: number, threshold = 160): MonoBitmap {
  const paddedWidth = Math.ceil(width / 8) * 8
  const bytesPerRow = paddedWidth / 8
  const data = new Uint8Array(bytesPerRow * height)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const alpha = rgba[i + 3] / 255
      // Transparent pixels count as white paper.
      const luminance = (0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) * alpha + 255 * (1 - alpha)
      if (luminance < threshold) data[y * bytesPerRow + (x >> 3)] |= 0x80 >> (x & 7)
    }
  }
  return { width: paddedWidth, height, data }
}

const ESC = 0x1b
const GS = 0x1d
/** Printers handle raster images more reliably in bands than in one block. */
const BAND_ROWS = 128

function rasterBands(bitmap: MonoBitmap): number[] {
  const bytesPerRow = bitmap.width / 8
  const out: number[] = []
  for (let top = 0; top < bitmap.height; top += BAND_ROWS) {
    const rows = Math.min(BAND_ROWS, bitmap.height - top)
    // GS v 0 m xL xH yL yH d1...dk
    out.push(GS, 0x76, 0x30, 0, bytesPerRow & 0xff, bytesPerRow >> 8, rows & 0xff, rows >> 8)
    const start = top * bytesPerRow
    for (let i = start; i < start + rows * bytesPerRow; i++) out.push(bitmap.data[i])
  }
  return out
}

function feedDots(dots: number): number[] {
  const out: number[] = []
  let remaining = Math.max(0, Math.round(dots))
  while (remaining > 0) {
    const step = Math.min(255, remaining)
    out.push(ESC, 0x4a, step) // ESC J n: feed n dots
    remaining -= step
  }
  return out
}

export interface LabelJobOptions {
  /**
   * Use the printer's own label-gap sensor (GS FF: feed to the next label)
   * instead of feeding a measured gap. Only some printers support it.
   */
  gapSensor?: boolean
}

/**
 * One print job for several labels. Each label image is exactly one label
 * high; after it the paper moves on by the gap (or to the next label, with
 * the gap sensor), so the next label starts at the top of the next sticker.
 */
export function buildLabelJob(labels: MonoBitmap[], gapMm: number, options: LabelJobOptions = {}): Uint8Array {
  const bytes: number[] = [ESC, 0x40] // ESC @: reset
  bytes.push(ESC, 0x33, 0) // ESC 3 0: no extra line spacing between bands
  for (const label of labels) {
    // Append byte by byte: spreading a whole label (tens of thousands of
    // bytes) into push() can exceed the engine's argument limit.
    for (const byte of rasterBands(label)) bytes.push(byte)
    if (options.gapSensor) bytes.push(GS, 0x0c) // GS FF: feed to the next label
    else for (const byte of feedDots(gapMm * DOTS_PER_MM)) bytes.push(byte)
  }
  bytes.push(ESC, 0x32) // ESC 2: default line spacing again
  return Uint8Array.from(bytes)
}

/** Only moves the paper forward, for lining the roll up with the print head. */
export function buildFeedJob(mm: number): Uint8Array {
  return Uint8Array.from([ESC, 0x40, ...feedDots(mm * DOTS_PER_MM)])
}
