"use client";

import { useEffect, useSyncExternalStore } from "react";

/**
 * When to offer installing OpenJury. Not on a first visit: only once the
 * visitor has done something that shows they will be back, and not again for
 * a while after they dismiss the offer. The install page stays open to anyone.
 */
export const INSTALL_OFFER_KEY = "openjury:install-offer";

/** What earns the offer, besides coming back. Kept in one place. */
export const INSTALL_TRIGGERS = ["account-created", "joined-group", "voted"] as const;
export type InstallTrigger = (typeof INSTALL_TRIGGERS)[number];

/** A dismissed offer stays away this long. */
export const DISMISS_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000;
/** A visit after this long without one counts as coming back. */
export const RETURN_VISIT_GAP_MS = 30 * 60 * 1000;

export type InstallOfferState = {
  visits: number;
  lastVisit: number | null;
  engaged: InstallTrigger[];
  dismissedAt: number | null;
};

export const EMPTY_STATE: InstallOfferState = { visits: 0, lastVisit: null, engaged: [], dismissedAt: null };

export function parseState(stored: string | null): InstallOfferState {
  try {
    const value = JSON.parse(stored ?? "null") as Partial<InstallOfferState> | null;
    if (!value || typeof value !== "object") return EMPTY_STATE;
    const number = (input: unknown) => (typeof input === "number" && Number.isFinite(input) ? input : null);
    return {
      visits: number(value.visits) ?? 0,
      lastVisit: number(value.lastVisit),
      engaged: Array.isArray(value.engaged)
        ? value.engaged.filter((trigger): trigger is InstallTrigger => INSTALL_TRIGGERS.includes(trigger as InstallTrigger))
        : [],
      dismissedAt: number(value.dismissedAt),
    };
  } catch {
    return EMPTY_STATE;
  }
}

/** A page view: counts as a new visit after a quiet gap, and keeps the visit going otherwise. */
export function recordVisit(state: InstallOfferState, now: number): InstallOfferState {
  const returning = state.lastVisit === null || now - state.lastVisit >= RETURN_VISIT_GAP_MS;
  return { ...state, visits: state.visits + (returning ? 1 : 0), lastVisit: now };
}

export function recordEngagement(state: InstallOfferState, trigger: InstallTrigger): InstallOfferState {
  return state.engaged.includes(trigger) ? state : { ...state, engaged: [...state.engaged, trigger] };
}

export function dismiss(state: InstallOfferState, now: number): InstallOfferState {
  return { ...state, dismissedAt: now };
}

export function shouldOffer(state: InstallOfferState, now: number) {
  if (state.dismissedAt !== null && now - state.dismissedAt < DISMISS_COOLDOWN_MS) return false;
  return state.engaged.length > 0 || state.visits >= 2;
}

type OfferStorage = Pick<Storage, "getItem" | "setItem">;

export function createInstallOfferStore(storage: () => OfferStorage | undefined, clock: () => number = Date.now) {
  const listeners = new Set<() => void>();
  let cachedRaw: string | null | undefined;
  let cached = EMPTY_STATE;
  const read = () => {
    let raw: string | null = null;
    try {
      raw = storage()?.getItem(INSTALL_OFFER_KEY) ?? null;
    } catch {}
    if (raw !== cachedRaw) {
      cachedRaw = raw;
      cached = parseState(raw);
    }
    return cached;
  };
  const update = (change: (state: InstallOfferState, now: number) => InstallOfferState) => {
    const next = change(read(), clock());
    try {
      storage()?.setItem(INSTALL_OFFER_KEY, JSON.stringify(next));
    } catch {
      // Without storage the offer never appears; the install page still works.
    }
    for (const listener of listeners) listener();
  };
  return {
    read,
    offered: () => shouldOffer(read(), clock()),
    visit: () => update(recordVisit),
    engage: (trigger: InstallTrigger) => update((state) => recordEngagement(state, trigger)),
    dismiss: () => update(dismiss),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

const browserStore = createInstallOfferStore(() => (typeof window === "undefined" ? undefined : window.localStorage));

/** Note something that earns the install offer. */
export function noteInstallTrigger(trigger: InstallTrigger) {
  browserStore.engage(trigger);
}

export function dismissInstallOffer() {
  browserStore.dismiss();
}

/** Records this page view, and says whether to offer installing now. */
export function useInstallOffer(): [boolean, () => void] {
  useEffect(() => browserStore.visit(), []);
  const offered = useSyncExternalStore(browserStore.subscribe, browserStore.offered, () => false);
  return [offered, browserStore.dismiss];
}
