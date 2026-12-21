"use client";

import { useSyncExternalStore } from "react";

/**
 * "View as member": a platform admin's display preference that hides their
 * platform and group admin tools, to see the app as most people do. It only
 * changes what the interface offers. The server keeps the account's real
 * permissions, and anything done in this view really happens.
 */
export const VIEW_AS_MEMBER_KEY = "openjury:view-as-member";

type ViewModeStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;
type StorageEvents = Pick<Window, "addEventListener" | "removeEventListener">;

export function createViewModeStore(storage: () => ViewModeStorage | undefined, events?: StorageEvents) {
  const listeners = new Set<() => void>();
  const read = () => {
    try {
      return storage()?.getItem(VIEW_AS_MEMBER_KEY) === "1";
    } catch {
      return false;
    }
  };
  return {
    read,
    set(on: boolean) {
      try {
        if (on) storage()?.setItem(VIEW_AS_MEMBER_KEY, "1");
        else storage()?.removeItem(VIEW_AS_MEMBER_KEY);
      } catch {
        // Storage may be unavailable (private mode); the switch then does nothing.
      }
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      // Other tabs of the same browser switch too.
      const onStorage = (event: Event) => {
        const key = (event as StorageEvent).key;
        if (key === VIEW_AS_MEMBER_KEY || key === null) listener();
      };
      events?.addEventListener("storage", onStorage);
      return () => {
        listeners.delete(listener);
        events?.removeEventListener("storage", onStorage);
      };
    },
  };
}

const browserStore = createViewModeStore(
  () => (typeof window === "undefined" ? undefined : window.localStorage),
  typeof window === "undefined" ? undefined : window,
);

/** The stored preference and its setter. Apply it only for verified platform admins. */
export function useViewAsMember(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(browserStore.subscribe, browserStore.read, () => false);
  return [on, browserStore.set];
}

/** The viewer's own group role as the interface should treat it. */
export function effectiveGroupRole<Role extends string>(role: Role | null | undefined, memberView: boolean): Role | "member" | null {
  if (role == null) return null;
  return memberView && role === "admin" ? "member" : role;
}
