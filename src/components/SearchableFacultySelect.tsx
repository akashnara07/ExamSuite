import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import type { FacultyProfile } from '../types/exam';
import {
  filterFacultyDropdownOptions,
  getSortedFacultyForDropdown,
} from '../services/facultyDirectory';

export interface SearchableFacultySelectProps {
  /** Complete Faculty Master list (component filters to active + current assigned automatically) */
  facultyProfiles: FacultyProfile[];
  /** Currently selected FacultyProfile ID (or empty string / null if unassigned) */
  value: string | null | undefined;
  /** Called with the newly selected FacultyProfile ID (or '' if cleared) */
  onChange: (nextProfileId: string) => void;
  /** Placeholder shown when no faculty is selected */
  placeholder?: string;
  /** Allow clearing back to unassigned / Not Allocated */
  allowClear?: boolean;
  /** Label for the clear/unassigned option when allowClear is true */
  clearLabel?: string;
  /** Disable opening the dropdown */
  disabled?: boolean;
  /** Optional custom styling on trigger button */
  triggerClassName?: string;
  /** Accessible label */
  ariaLabel?: string;
  /** Compact size variant for dense tables */
  compact?: boolean;
}

function formatPrimaryFacultyDisplay(profile: FacultyProfile): string {
  const id = (profile.facultyCode || profile.username || '').trim();
  return id ? `${profile.fullName} – ${id}` : profile.fullName;
}

/**
 * Reusable searchable Faculty selection combobox for SRMCOP ExamSuite.
 *
 * Ordering & Display Rules:
 * - Internally ordered department-wise -> designation-wise (highest to lowest) -> A-Z by name.
 * - NEVER displays department headings, department names, or department labels in the list.
 * - Displays each faculty strictly as `Faculty Name – Faculty ID` with institutional email underneath.
 * - Filters immediately by Faculty Name, Faculty ID, or Institutional Email.
 * - Shows active faculty only for new assignments; preserves a currently assigned inactive profile
 *   only as the existing selection so it remains visible when editing.
 */
export const SearchableFacultySelect: React.FC<SearchableFacultySelectProps> = ({
  facultyProfiles,
  value,
  onChange,
  placeholder = '— Select Primary Faculty —',
  allowClear = true,
  clearLabel = '— Not Allocated —',
  disabled = false,
  triggerClassName = '',
  ariaLabel = 'Select faculty member',
  compact = false,
}) => {
  const currentValue = (value || '').trim();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Ordered internally department-wise -> designation-wise -> A-Z (department names never shown)
  const orderedOptions = useMemo(
    () => getSortedFacultyForDropdown(facultyProfiles, currentValue || null),
    [facultyProfiles, currentValue]
  );

  const selectedProfile = useMemo(
    () => orderedOptions.find((p) => p.id === currentValue) ?? null,
    [orderedOptions, currentValue]
  );

  const filteredOptions = useMemo(
    () => filterFacultyDropdownOptions(orderedOptions, query),
    [orderedOptions, query]
  );

  // Compute dropdown portal position anchored to trigger button, flipping upward if needed
  const updatePosition = () => {
    const trigger = triggerRef.current;
    if (!trigger) return;
    const rect = trigger.getBoundingClientRect();
    const viewportHeight = window.innerHeight;
    const viewportWidth = window.innerWidth;
    const desiredWidth = Math.max(rect.width, 300);
    const maxWidth = Math.min(desiredWidth, viewportWidth - 24);
    const left = Math.max(12, Math.min(rect.left, viewportWidth - maxWidth - 12));

    const spaceBelow = viewportHeight - rect.bottom - 12;
    const spaceAbove = rect.top - 12;
    const estimatedMenuHeight = 320;
    const openUpward = spaceBelow < 220 && spaceAbove > spaceBelow;

    if (openUpward) {
      setMenuStyle({
        position: 'fixed',
        left,
        width: maxWidth,
        bottom: viewportHeight - rect.top + 6,
        maxHeight: Math.min(estimatedMenuHeight, Math.max(180, spaceAbove)),
        zIndex: 9999,
      });
    } else {
      setMenuStyle({
        position: 'fixed',
        left,
        width: maxWidth,
        top: rect.bottom + 6,
        maxHeight: Math.min(estimatedMenuHeight, Math.max(180, spaceBelow)),
        zIndex: 9999,
      });
    }
  };

  useEffect(() => {
    if (!open) return;
    updatePosition();
    const focusTimer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 10);

    const handleScrollOrResize = () => updatePosition();
    const handleOutsideClick = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (
        triggerRef.current?.contains(target) ||
        menuRef.current?.contains(target)
      ) {
        return;
      }
      setOpen(false);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };

    window.addEventListener('resize', handleScrollOrResize);
    window.addEventListener('scroll', handleScrollOrResize, true);
    document.addEventListener('mousedown', handleOutsideClick);
    document.addEventListener('keydown', handleKeyDown);

    return () => {
      window.clearTimeout(focusTimer);
      window.removeEventListener('resize', handleScrollOrResize);
      window.removeEventListener('scroll', handleScrollOrResize, true);
      document.removeEventListener('mousedown', handleOutsideClick);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      const selectedIdx = filteredOptions.findIndex((p) => p.id === currentValue);
      setHighlightedIndex(selectedIdx >= 0 ? selectedIdx : 0);
    }
  }, [open, query, filteredOptions, currentValue]);

  const handleToggle = () => {
    if (disabled) return;
    setOpen((prev) => {
      if (!prev) setQuery('');
      return !prev;
    });
  };

  const handleSelectProfile = (profile: FacultyProfile) => {
    // Inactive profiles cannot be newly selected (only retained if already selected)
    if (!profile.active && profile.id !== currentValue) return;
    onChange(profile.id);
    setOpen(false);
    setQuery('');
  };

  const handleClearSelection = () => {
    onChange('');
    setOpen(false);
    setQuery('');
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setHighlightedIndex((prev) =>
        filteredOptions.length === 0 ? 0 : Math.min(prev + 1, filteredOptions.length - 1)
      );
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setHighlightedIndex((prev) => Math.max(prev - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = filteredOptions[highlightedIndex];
      if (target) handleSelectProfile(target);
    }
  };

  return (
    <div className="relative w-full">
      <button
        ref={triggerRef}
        type="button"
        onClick={handleToggle}
        disabled={disabled}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-label={ariaLabel}
        className={`glass-input w-full text-left flex items-center justify-between gap-2 transition cursor-pointer disabled:opacity-55 disabled:cursor-not-allowed ${
          compact ? 'px-2.5 py-1.5 rounded-xl text-[12px]' : 'px-3 py-2 rounded-xl text-[12.5px]'
        } ${triggerClassName}`}
      >
        <span
          className={`truncate ${
            selectedProfile ? 'text-[#172554] font-medium' : 'text-[#64748B]'
          }`}
        >
          {selectedProfile ? (
            <>
              {formatPrimaryFacultyDisplay(selectedProfile)}
              {!selectedProfile.active && (
                <span className="ml-1.5 text-[11px] font-semibold text-amber-700">
                  (Inactive)
                </span>
              )}
            </>
          ) : (
            placeholder
          )}
        </span>
        <ChevronDown
          className={`w-3.5 h-3.5 text-[#64748B] shrink-0 transition-transform ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      {open &&
        createPortal(
          <div
            ref={menuRef}
            style={menuStyle}
            role="listbox"
            aria-label={ariaLabel}
            className="glass-panel-strong rounded-2xl border border-white/90 shadow-[0_18px_42px_-12px_rgba(23,37,84,0.28)] flex flex-col overflow-hidden bg-white/95 backdrop-blur-xl"
          >
            {/* Instant Search Input */}
            <div className="p-2 border-b border-slate-200/75 bg-white/75 shrink-0">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#64748B] absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  onKeyDown={handleSearchKeyDown}
                  placeholder="Search by name, Faculty ID, or email…"
                  className="glass-input w-full rounded-xl pl-8 pr-7 py-1.5 text-[12px] text-[#172554]"
                />
                {query && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#172554] p-0.5 cursor-pointer"
                    aria-label="Clear search"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </div>
            </div>

            {/* Flat Option List (Internally Sorted Dept -> Designation -> Name; NO Department Names Displayed) */}
            <div className="overflow-y-auto flex-1 py-1">
              {allowClear && !query.trim() && (
                <button
                  type="button"
                  role="option"
                  aria-selected={!currentValue}
                  onClick={handleClearSelection}
                  className={`w-full px-3 py-2 text-left text-[12px] flex items-center justify-between gap-2 transition cursor-pointer ${
                    !currentValue
                      ? 'bg-[#3975E8]/10 text-[#172554] font-semibold'
                      : 'text-[#64748B] hover:bg-slate-100/80'
                  }`}
                >
                  <span>{clearLabel}</span>
                  {!currentValue && <Check className="w-3.5 h-3.5 text-[#3975E8] shrink-0" />}
                </button>
              )}

              {filteredOptions.length === 0 ? (
                <div className="px-3 py-5 text-center text-[12px] text-[#64748B]">
                  No active faculty members match &ldquo;{query.trim()}&rdquo;.
                </div>
              ) : (
                filteredOptions.map((profile, idx) => {
                  const isSelected = profile.id === currentValue;
                  const isHighlighted = idx === highlightedIndex;
                  const isCurrentInactive = !profile.active && isSelected;

                  return (
                    <button
                      key={profile.id}
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      onMouseEnter={() => setHighlightedIndex(idx)}
                      onClick={() => handleSelectProfile(profile)}
                      className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 transition cursor-pointer ${
                        isSelected
                          ? 'bg-[#3975E8]/12 text-[#172554]'
                          : isHighlighted
                          ? 'bg-slate-100/85 text-[#172554]'
                          : 'text-[#172554] hover:bg-slate-100/75'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <p className="text-[12.5px] font-medium text-[#172554] truncate leading-snug">
                          {formatPrimaryFacultyDisplay(profile)}
                          {isCurrentInactive && (
                            <span className="ml-1.5 text-[11px] font-semibold text-amber-700">
                              (Inactive – Current)
                            </span>
                          )}
                        </p>
                        {profile.email && (
                          <p className="text-[11px] text-[#64748B] truncate leading-tight mt-0.5">
                            {profile.email}
                          </p>
                        )}
                      </div>
                      {isSelected && (
                        <Check className="w-3.5 h-3.5 text-[#3975E8] shrink-0" />
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
};
