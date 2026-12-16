import { useEffect, useMemo, useState } from 'react'

export const PAGE_ROWS = 50

/**
 * Shows long lists 50 rows at a time so phones stay responsive. The page goes
 * back to the first one whenever `resetKey` (for example the filters) changes.
 */
export function usePaged<T>(rows: T[], resetKey: unknown, pageSize = PAGE_ROWS) {
  const [page, setPage] = useState(0)
  const pageCount = Math.max(1, Math.ceil(rows.length / pageSize))
  const key = JSON.stringify(resetKey)
  useEffect(() => { setPage(0) }, [key])
  const current = Math.min(page, pageCount - 1)
  const visible = useMemo(() => rows.slice(current * pageSize, (current + 1) * pageSize), [rows, current, pageSize])
  return { visible, page: current, pageCount, setPage, total: rows.length, pageSize }
}

interface Props {
  page: number
  pageCount: number
  total: number
  pageSize: number
  setPage: (page: number) => void
}

export default function Pager({ page, pageCount, total, pageSize, setPage }: Props) {
  if (pageCount <= 1) return null
  const first = page * pageSize + 1
  const last = Math.min(total, (page + 1) * pageSize)
  return (
    <nav aria-label="Pages" className="flex items-center justify-between gap-3 border-t border-slate-100 px-4 py-3 text-sm text-slate-500">
      <span>{first}–{last} of {total}</span>
      <div className="flex items-center gap-2">
        <button type="button" onClick={() => setPage(page - 1)} disabled={page === 0} className="secondary-button min-h-10 px-3 disabled:opacity-40">Previous</button>
        <span className="tabular">Page {page + 1} of {pageCount}</span>
        <button type="button" onClick={() => setPage(page + 1)} disabled={page >= pageCount - 1} className="secondary-button min-h-10 px-3 disabled:opacity-40">Next</button>
      </div>
    </nav>
  )
}
