/** One page of a result list, as the pager renders it. Pages are numbered from 1. */
export interface Page<T> {
  items: T[];
  page: number;
  totalPages: number;
  hasPrev: boolean;
  hasNext: boolean;
}

/** The items of page `page` when the list is split into pages of `perPage` items. */
export function paginate<T>(items: readonly T[], page: number, perPage: number): Page<T> {
  if (!Number.isInteger(perPage) || perPage < 1) throw new RangeError(`invalid perPage: ${perPage}`);
  if (!Number.isInteger(page)) throw new RangeError(`invalid page: ${page}`);
  const totalPages = Math.max(1, Math.ceil(items.length / perPage));
  const current = Math.min(Math.max(page, 1), totalPages);
  const start = (current - 1) * perPage;
  return {
    items: items.slice(start, start + perPage),
    page: current,
    totalPages,
    hasPrev: current > 1,
    hasNext: current < totalPages,
  };
}
