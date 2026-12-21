"use client";

import { useRef, type KeyboardEvent, type ReactNode } from "react";

export type TabItem<T extends string> = { id: T; label: string; count?: number };

/**
 * WAI-ARIA tabs with automatic activation: arrow keys, Home and End move the
 * selection, and only the selected tab is in the Tab order. On narrow screens
 * the tabs wrap onto another row rather than scroll out of view.
 */
export function TabList<T extends string>({ label, idPrefix, tabs, selected, onSelect }: {
  label: string;
  idPrefix: string;
  tabs: TabItem<T>[];
  selected: T;
  onSelect: (tab: T) => void;
}) {
  const buttons = useRef(new Map<T, HTMLButtonElement>());

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const last = tabs.length - 1;
    const next = event.key === "ArrowRight" ? (index === last ? 0 : index + 1)
      : event.key === "ArrowLeft" ? (index === 0 ? last : index - 1)
        : event.key === "Home" ? 0
          : event.key === "End" ? last
            : -1;
    if (next < 0) return;
    event.preventDefault();
    onSelect(tabs[next].id);
    buttons.current.get(tabs[next].id)?.focus();
  }

  return (
    <div role="tablist" aria-label={label} className="tab-list">
      {tabs.map((tab, index) => {
        const active = tab.id === selected;
        return (
          <button
            key={tab.id}
            ref={(node) => {
              if (node) buttons.current.set(tab.id, node);
              else buttons.current.delete(tab.id);
            }}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${tab.id}`}
            aria-selected={active}
            aria-controls={`${idPrefix}-panel-${tab.id}`}
            tabIndex={active ? 0 : -1}
            className="tab"
            onClick={() => onSelect(tab.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {tab.label}
            {/* The space keeps the accessible name readable: "Entries (5)". */}
            {tab.count !== undefined && <span className="tab-count">{` (${tab.count})`}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** A tab's content. Hidden panels stay mounted, so a half-filled form survives a tab switch. */
export function TabPanel({ idPrefix, id, selected, children }: {
  idPrefix: string;
  id: string;
  selected: boolean;
  children: ReactNode;
}) {
  return (
    <div
      role="tabpanel"
      id={`${idPrefix}-panel-${id}`}
      aria-labelledby={`${idPrefix}-tab-${id}`}
      hidden={!selected}
      tabIndex={0}
      className="tab-panel space-y-6"
    >
      {children}
    </div>
  );
}
