/* eslint-disable react-hooks/exhaustive-deps */
/* eslint-disable @typescript-eslint/no-explicit-any */

import React, { useState, useEffect, type JSX } from 'react';
import {
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  Search,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Loader2,
  X,
} from 'lucide-react';

// ============================================
// TYPE DEFINITIONS
// ============================================

export interface Column<T> {
  accessorKey: keyof T;
  header: string;
  size?: string;
  sortable?: boolean;
  cell?: (value: any, row: T) => React.ReactNode;
}

export interface FilterOption {
  label: string;
  value: string;
}

export interface ColumnFilter<T> {
  /** Which column key this filter targets */
  accessorKey: keyof T;
  /** Label shown in the filter dropdown button */
  label: string;
  /** All available options */
  options: FilterOption[];
}

export interface DataTableProps<T> {
  data: T[];
  columns: Column<T>[];
  enableSearch?: boolean;
  enablePagination?: boolean;
  enableSorting?: boolean;
  pageSize?: number;
  searchPlaceholder?: string;
  isSSEActive?: boolean;
  isLoading?: boolean;
  /** Column-based filter dropdowns rendered next to the search bar */
  columnFilters?: ColumnFilter<T>[];
  /** Extra content in the toolbar area (e.g. status-tab group) */
  toolbarLeft?: React.ReactNode;
  /** Additional controls in the right portion of the toolbar */
  toolbarRight?: React.ReactNode;
  /** Callback when a row is clicked */
  onRowClick?: (row: T) => void;
  /** Function to determine if a row should be highlighted */
  isRowSelected?: (row: T) => boolean;
  /** Override class on the wrapper div */
  className?: string;
}

interface SortingState {
  column: string | null;
  direction: 'asc' | 'desc' | null;
}

// ============================================
// REUSABLE DataTable COMPONENT
// ============================================

function DataTable<T extends Record<string, any>>({
  data,
  columns,
  enableSearch = true,
  enablePagination = true,
  enableSorting = true,
  pageSize = 10,
  searchPlaceholder = 'Search…',
  isSSEActive = false,
  isLoading = false,
  columnFilters = [],
  toolbarLeft,
  toolbarRight,
  onRowClick,
  isRowSelected,
  className = '',
}: DataTableProps<T>): JSX.Element {
  const [sorting, setSorting] = useState<SortingState>({ column: null, direction: null });
  const [globalFilter, setGlobalFilter] = useState('');
  const [activeFilters, setActiveFilters] = useState<Record<string, string>>({});
  const [openDropdown, setOpenDropdown] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(0);
  const [rowsPerPage, setRowsPerPage] = useState(pageSize);

  // ── close dropdown on outside click ──────────────────────────────────────
  useEffect(() => {
    if (!openDropdown) return;
    const handler = () => setOpenDropdown(null);
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, [openDropdown]);

  // ── filter ────────────────────────────────────────────────────────────────
  let processed = data;

  if (enableSearch && globalFilter) {
    processed = processed.filter(row =>
      columns.some(col => {
        const val = row[col.accessorKey];
        return val?.toString().toLowerCase().includes(globalFilter.toLowerCase());
      })
    );
  }

  Object.entries(activeFilters).forEach(([key, val]) => {
    if (!val) return;
    processed = processed.filter(row => row[key as keyof T]?.toString() === val);
  });

  // ── sort ──────────────────────────────────────────────────────────────────
  if (enableSorting && sorting.column) {
    processed = [...processed].sort((a, b) => {
      const av = a[sorting.column as keyof T];
      const bv = b[sorting.column as keyof T];
      if (av < bv) return sorting.direction === 'asc' ? -1 : 1;
      if (av > bv) return sorting.direction === 'asc' ? 1 : -1;
      return 0;
    });
  }

  // ── paginate ──────────────────────────────────────────────────────────────
  const totalItems = processed.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / rowsPerPage));
  const paginated = enablePagination
    ? processed.slice(currentPage * rowsPerPage, (currentPage + 1) * rowsPerPage)
    : processed;

  // reset page when filters/search change
  useEffect(() => { setCurrentPage(0); }, [globalFilter, JSON.stringify(activeFilters), rowsPerPage]);

  const handleSort = (key: string) => {
    if (!enableSorting) return;
    setSorting(prev => ({
      column: key,
      direction: prev.column === key && prev.direction === 'asc' ? 'desc' : 'asc',
    }));
  };

  const setColumnFilter = (key: string, val: string) => {
    setActiveFilters(prev => ({ ...prev, [key]: val }));
    setOpenDropdown(null);
  };

  const clearFilter = (key: string) => {
    setActiveFilters(prev => { const n = { ...prev }; delete n[key]; return n; });
  };

  const hasActiveFilters = Object.values(activeFilters).some(Boolean) || !!globalFilter;

  const clearAll = () => {
    setGlobalFilter('');
    setActiveFilters({});
  };

  const startItem = totalItems === 0 ? 0 : currentPage * rowsPerPage + 1;
  const endItem = Math.min((currentPage + 1) * rowsPerPage, totalItems);

  return (
    <div className={`ts-dt ${className}`}>

      {/* ── Toolbar ── */}
      {(enableSearch || columnFilters.length > 0 || toolbarLeft || toolbarRight) && (
        <div className="ts-dt-toolbar">
          {/* left slot */}
          {toolbarLeft && <div className="ts-dt-toolbar-left">{toolbarLeft}</div>}

          {/* search + column filters */}
          <div className="ts-dt-toolbar-filters">
            {enableSearch && (
              <div className="ts-dt-search">
                <Search className="ts-dt-search-icon" size={13} />
                <input
                  type="text"
                  value={globalFilter}
                  onChange={e => setGlobalFilter(e.target.value)}
                  placeholder={searchPlaceholder}
                />
                {globalFilter && (
                  <button className="ts-dt-search-clear" onClick={() => setGlobalFilter('')} aria-label="Clear search">
                    <X size={11} />
                  </button>
                )}
              </div>
            )}

            {columnFilters.map(cf => {
              const active = activeFilters[cf.accessorKey as string];
              const isOpen = openDropdown === cf.accessorKey as string;
              const selectedLabel = cf.options.find(o => o.value === active)?.label;
              return (
                <div
                  key={cf.accessorKey as string}
                  className="ts-dt-filter-wrap"
                  onMouseDown={e => e.stopPropagation()}
                >
                  <button
                    className={`ts-dt-filter-btn ${active ? 'is-active' : ''}`}
                    onClick={() => setOpenDropdown(isOpen ? null : cf.accessorKey as string)}
                  >
                    {selectedLabel ?? cf.label}
                    <ChevronRight className={`ts-dt-filter-chevron ${isOpen ? 'is-open' : ''}`} size={11} />
                    {active && (
                      <span
                        className="ts-dt-filter-clear"
                        onClick={e => { e.stopPropagation(); clearFilter(cf.accessorKey as string); }}
                        role="button"
                        aria-label="Clear filter"
                      >
                        <X size={9} />
                      </span>
                    )}
                  </button>
                  {isOpen && (
                    <div className="ts-dt-filter-menu">
                      <button
                        className={`ts-dt-filter-opt ${!active ? 'is-selected' : ''}`}
                        onClick={() => setColumnFilter(cf.accessorKey as string, '')}
                      >
                        All
                      </button>
                      {cf.options.map(opt => (
                        <button
                          key={opt.value}
                          className={`ts-dt-filter-opt ${active === opt.value ? 'is-selected' : ''}`}
                          onClick={() => setColumnFilter(cf.accessorKey as string, opt.value)}
                        >
                          {opt.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}

            {hasActiveFilters && (
              <button className="ts-dt-clear-all" onClick={clearAll}>
                <X size={10} /> Clear all
              </button>
            )}
          </div>

          {/* right slot */}
          {toolbarRight && <div className="ts-dt-toolbar-right">{toolbarRight}</div>}
        </div>
      )}

      {/* ── SSE badge ── */}
      {isSSEActive && (
        <div className="ts-dt-sse">
          <Loader2 size={12} className="ts-dt-spin" />
          <span>Live — real-time updates active</span>
        </div>
      )}

      {/* ── Table ── */}
      <div className="ts-dt-scroll">
        <table className="ts-dt-table">
          <thead>
            <tr>
              {columns.map(col => {
                const isSorted = sorting.column === String(col.accessorKey);
                const canSort = enableSorting && col.sortable !== false;
                return (
                  <th
                    key={String(col.accessorKey)}
                    style={col.size ? { width: col.size } : undefined}
                    className={canSort ? 'is-sortable' : ''}
                    onClick={() => canSort && handleSort(String(col.accessorKey))}
                    aria-sort={isSorted ? (sorting.direction === 'asc' ? 'ascending' : 'descending') : undefined}
                  >
                    <div className="ts-dt-th-inner">
                      <span>{col.header}</span>
                      {canSort && (
                        <span className="ts-dt-sort-icon" aria-hidden="true">
                          {isSorted && sorting.direction === 'asc' ? (
                            <ArrowUp size={11} />
                          ) : isSorted && sorting.direction === 'desc' ? (
                            <ArrowDown size={11} />
                          ) : (
                            <ArrowUpDown size={11} />
                          )}
                        </span>
                      )}
                    </div>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {isLoading ? (
              <tr>
                <td colSpan={columns.length} className="ts-dt-state-cell">
                  <div className="ts-dt-state">
                    <Loader2 size={18} className="ts-dt-spin" />
                    <span>Loading…</span>
                  </div>
                </td>
              </tr>
            ) : paginated.length === 0 ? (
              <tr>
                <td colSpan={columns.length} className="ts-dt-state-cell">
                  <div className="ts-dt-state">
                    <span>No data found</span>
                  </div>
                </td>
              </tr>
            ) : (
              paginated.map((row, idx) => (
                <tr
                  key={idx}
                  className={`${onRowClick ? 'is-clickable' : ''} ${isRowSelected?.(row) ? 'is-selected' : ''}`}
                  onClick={() => onRowClick?.(row)}
                >
                  {columns.map(col => (
                    <td key={String(col.accessorKey)}>
                      {col.cell ? col.cell(row[col.accessorKey], row) : row[col.accessorKey]}
                    </td>
                  ))}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* ── Pagination ── */}
      {enablePagination && !isLoading && (
        <div className="ts-dt-pagination">
          <div className="ts-dt-page-size">
            <span>Rows</span>
            <select
              value={rowsPerPage}
              onChange={e => setRowsPerPage(Number(e.target.value))}
            >
              {[5, 10, 20, 50, 100].map(s => (
                <option key={s} value={s}>{s}</option>
              ))}
            </select>
          </div>

          <span className="ts-dt-page-info">
            {startItem}–{endItem} of {totalItems}
          </span>

          <div className="ts-dt-page-btns">
            <button onClick={() => setCurrentPage(0)} disabled={currentPage === 0} aria-label="First page">
              <ChevronsLeft size={13} />
            </button>
            <button onClick={() => setCurrentPage(p => Math.max(0, p - 1))} disabled={currentPage === 0} aria-label="Previous page">
              <ChevronLeft size={13} />
            </button>
            <span className="ts-dt-page-num">{currentPage + 1} / {totalPages}</span>
            <button onClick={() => setCurrentPage(p => Math.min(totalPages - 1, p + 1))} disabled={currentPage >= totalPages - 1} aria-label="Next page">
              <ChevronRight size={13} />
            </button>
            <button onClick={() => setCurrentPage(totalPages - 1)} disabled={currentPage >= totalPages - 1} aria-label="Last page">
              <ChevronsRight size={13} />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default DataTable;
