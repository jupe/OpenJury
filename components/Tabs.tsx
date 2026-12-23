"use client";

import { useRef, type KeyboardEvent, type ReactNode } from "react";
import { Icon, type IconName } from "@/components/IconButton";

export type TabItem<T extends string> = { id: T; label: string; count?: number; /** What the count means, when it is not simply how many the tab holds. */ countLabel?: string; icon?: IconName };

/** " (5)", or " – Wants to join (2)" when the count needs explaining. */
function countText({ count, countLabel }: TabItem<string>) {
  if (count === undefined) return "";
  return countLabel ? ` – ${countLabel}` : ` (${count})`;
}

/**
 * WAI-ARIA tabs with automatic activation: arrow keys, Home and End move the
 * selection, and only the selected tab is in the Tab order. Tabs with an icon
 * show only the icon on phones, so they fit on one row; the label and count
 * stay in the accessible name and tooltip, and show beside the icon from md (768 px) up.
 * A count shows as a badge on the icon.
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
            title={tab.label + countText(tab)}
            className={tab.icon ? "tab tab-with-icon" : "tab"}
            onClick={() => onSelect(tab.id)}
            onKeyDown={(event) => onKeyDown(event, index)}
          >
            {/* The badge is drawn from data-count, so it stays out of the name and text. */}
            {tab.icon && (
              <span aria-hidden className="tab-icon" data-count={tab.count}>
                <Icon name={tab.icon} />
              </span>
            )}
            <span className="tab-label">
              {tab.label}
              {/* The space keeps the accessible name readable: "Entries (5)". */}
              {tab.count !== undefined && <span className="tab-count">{countText(tab)}</span>}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * A tab's content. Hidden panels stay mounted, so a half-filled form survives a tab switch.
 * `standalone` is for content that a viewer without tabs sees too: the same
 * element, so it keeps its state, but not announced as a tab panel.
 */
export function TabPanel({ idPrefix, id, selected, standalone = false, children }: {
  idPrefix: string;
  id: string;
  selected: boolean;
  standalone?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      {...(!standalone && { role: "tabpanel", "aria-labelledby": `${idPrefix}-tab-${id}`, tabIndex: 0 })}
      id={`${idPrefix}-panel-${id}`}
      hidden={!selected}
      className="tab-panel space-y-6"
    >
      {children}
    </div>
  );
}
