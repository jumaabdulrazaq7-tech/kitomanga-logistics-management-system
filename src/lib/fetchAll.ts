// Supabase (PostgREST) returns at most 1,000 rows per request by default, so a
// plain `select('*')` silently drops older records once a table grows past
// that. fetchAllRows reads a table page by page until a short page comes back.

export const PAGE_SIZE = 1000

type PageResult<T> = { data: T[] | null; error: { message: string } | null }
interface RangeQuery<T> {
  range: (from: number, to: number) => PromiseLike<PageResult<T>>
}

/**
 * `build` must return a fresh query (with a stable order, ideally ending on a
 * unique column such as `id`) each time it is called.
 */
export async function fetchAllRows<T>(
  build: () => RangeQuery<T>,
  pageSize = PAGE_SIZE,
): Promise<PageResult<T>> {
  const rows: T[] = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build().range(from, from + pageSize - 1)
    if (error) return { data: null, error }
    const page = data ?? []
    for (const row of page) rows.push(row)
    if (page.length < pageSize) return { data: rows, error: null }
  }
}
