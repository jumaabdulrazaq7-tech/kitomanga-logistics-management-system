// Spreadsheet (CSV) export for the list screens. Excel opens these directly;
// the byte-order mark makes it read names with accents correctly.

export type CsvValue = string | number | boolean | null | undefined

function cell(value: CsvValue): string {
  if (value === null || value === undefined) return ''
  let text = String(value)
  // A cell starting with = + - @ would run as a formula in Excel; prefix it so
  // it stays text. Plain negative numbers are left alone.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text) && !/^-?\d+(\.\d+)?$/.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

export function toCsv(headers: string[], rows: CsvValue[][]): string {
  return [headers, ...rows].map(row => row.map(cell).join(',')).join('\r\n')
}

export function downloadCsv(filename: string, headers: string[], rows: CsvValue[][]): void {
  downloadCsvText(filename, toCsv(headers, rows))
}

/** Downloads CSV text that is already built (reports with several tables). */
export function downloadCsvText(filename: string, csv: string): void {
  const blob = new Blob(['﻿', csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename.endsWith('.csv') ? filename : `${filename}.csv`
  document.body.appendChild(link)
  link.click()
  link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
