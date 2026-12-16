import { Search, X } from 'lucide-react';
import { useEffect, useId, useRef, useState, type ReactNode, type Ref } from 'react';
import { useLayout } from '../shell/layout';
import './ListHeading.css';

const ICON = { size: 18, strokeWidth: 1.75, 'aria-hidden': true } as const;

/**
 * A list's heading (design system §4.3, §6): its name, a search field, and an action slot
 * (the phone's "+"). On phones the field hides behind a search button and opens across the
 * header, with the name kept for screen readers; closing it clears the search.
 */
export function ListHeading({
  title,
  searchLabel,
  query,
  onQueryChange,
  action,
  headingRef,
}: {
  title: string;
  searchLabel: string;
  query: string;
  onQueryChange: (query: string) => void;
  action?: ReactNode;
  /** The heading, which code can focus when what had focus is gone. */
  headingRef?: Ref<HTMLHeadingElement>;
}) {
  const phone = useLayout() === 'phone';
  const [searchOpen, setSearchOpen] = useState(false);
  const inputId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const openButtonRef = useRef<HTMLButtonElement>(null);
  const showField = !phone || searchOpen;

  // Set when search closes, so focus goes back to the search button once it is rendered.
  const returnFocus = useRef(false);

  useEffect(() => {
    if (phone && searchOpen) inputRef.current?.focus();
    if (!searchOpen && returnFocus.current) {
      returnFocus.current = false;
      openButtonRef.current?.focus();
    }
  }, [phone, searchOpen]);

  const closeSearch = () => {
    returnFocus.current = true;
    setSearchOpen(false);
    onQueryChange('');
  };

  return (
    <div className="list-heading" data-search-open={phone && searchOpen}>
      <h1 ref={headingRef} tabIndex={-1} className={phone && searchOpen ? 'sr-only' : undefined}>
        {title}
      </h1>
      {showField ? (
        <form
          role="search"
          className="list-heading-search"
          onSubmit={(event) => {
            event.preventDefault();
          }}
        >
          <label htmlFor={inputId} className="sr-only">
            {searchLabel}
          </label>
          <Search {...ICON} className="list-heading-search-icon" />
          <input
            ref={inputRef}
            id={inputId}
            type="search"
            placeholder="Search"
            value={query}
            onChange={(event) => {
              onQueryChange(event.target.value);
            }}
            onKeyDown={(event) => {
              if (phone && event.key === 'Escape') {
                event.preventDefault();
                closeSearch();
              }
            }}
          />
          {phone && (
            <button
              type="button"
              className="btn btn-ghost btn-icon list-heading-icon-button"
              onClick={closeSearch}
            >
              <X {...ICON} />
              <span className="list-heading-tip">Close search</span>
            </button>
          )}
        </form>
      ) : (
        <button
          ref={openButtonRef}
          type="button"
          className="btn btn-ghost btn-icon list-heading-icon-button"
          onClick={() => {
            setSearchOpen(true);
          }}
        >
          <Search {...ICON} />
          <span className="list-heading-tip">{searchLabel}</span>
        </button>
      )}
      {!(phone && searchOpen) && action}
    </div>
  );
}
