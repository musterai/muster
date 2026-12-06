// File: src/web/components/ViewHeader.tsx
//
// The one header every top-level view opens with (DESIGN_LANGUAGE.md §4):
// accent icon, title, a muted count, then the view's actions, with at most one
// primary button. Filters stay folded away behind a Filters button that shows
// how many are active, so a narrowed view never looks like the whole of it.

import React, { useId, useState } from 'react';
import { SlidersHorizontal, type LucideIcon } from 'lucide-react';

export interface ViewHeaderFilters {
  /** The filter controls, laid out in a .muster-filter-bar when open. */
  content: React.ReactNode;
  /** How many filters differ from their default; shown on the button. */
  activeCount: number;
  /** Puts every filter back to its default. Offered while any is active. */
  onReset?: () => void;
}

export interface ViewHeaderProps {
  icon: LucideIcon;
  /** Plain text, or a control that stands in for the title (the board picker). */
  title: React.ReactNode;
  titleId?: string;
  /** A short count or status after the title, announced politely as it changes. */
  meta?: React.ReactNode;
  filters?: ViewHeaderFilters;
  /** Actions at the right: secondary first, the one primary button last. */
  children?: React.ReactNode;
}

export const ViewHeader: React.FC<ViewHeaderProps> = ({ icon: Icon, title, titleId, meta, filters, children }) => {
  const [filtersOpen, setFiltersOpen] = useState(false);
  const filterBarId = useId();
  return (
    <>
      <header className="muster-view-header">
        <div className="flex min-w-0 items-center gap-2">
          {typeof title === 'string'
            ? <h2 id={titleId} className="muster-view-title"><Icon className="muster-view-title-icon" aria-hidden="true" />{title}</h2>
            : <div className="muster-view-title"><Icon className="muster-view-title-icon" aria-hidden="true" />{title}</div>}
          {meta !== undefined && meta !== null && <span className="muster-view-meta" aria-live="polite">{meta}</span>}
        </div>
        {(filters || children) && (
          <div className="muster-view-actions">
            {filters && (
              <button
                type="button"
                className="muster-btn muster-btn-secondary"
                aria-expanded={filtersOpen}
                aria-controls={filtersOpen ? filterBarId : undefined}
                onClick={() => setFiltersOpen((open) => !open)}
              >
                <SlidersHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
                Filters
                {filters.activeCount > 0 && (
                  <span className="muster-count-badge">
                    {filters.activeCount}
                    <span className="sr-only"> active</span>
                  </span>
                )}
              </button>
            )}
            {children}
          </div>
        )}
      </header>
      {filters && filtersOpen && (
        <div id={filterBarId} className="muster-filter-bar" role="group" aria-label="Filters">
          {filters.content}
          {filters.onReset && filters.activeCount > 0 && (
            <button type="button" className="muster-btn muster-btn-ghost ml-auto" onClick={filters.onReset}>Reset filters</button>
          )}
        </div>
      )}
    </>
  );
};
