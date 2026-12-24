import { toCsv } from './csv.ts'

/**
 * One table of a report. The screen, the PDF and the Excel (CSV) download are
 * all made from the same sections, so they always show the same figures.
 */
export interface ReportSection {
  title?: string
  headers: string[]
  rows: string[][]
  /** Column indexes holding figures (right-aligned). */
  numeric?: number[]
  /** Column indexes holding customer data, which is never translated on screen. */
  verbatim?: number[]
  /** Row indexes shown in bold as totals. */
  totalRows?: number[]
}

/** Every section one below the other, each with its title and headings. */
export function sectionsToCsv(sections: ReportSection[]): string {
  return sections
    .map(section => [section.title ? toCsv([section.title], []) : '', toCsv(section.headers, section.rows)].filter(Boolean).join('\r\n'))
    .join('\r\n\r\n')
}

/** "Cargo Moved" + "2026-12-24" -> "Cargo-Moved-2026-12-24" */
export function reportFileName(title: string, date: string): string {
  return `${title.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${date}`
}
