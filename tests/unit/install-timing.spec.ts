import { expect, test } from "@playwright/test";
import {
  DISMISS_COOLDOWN_MS, EMPTY_STATE, INSTALL_OFFER_KEY, RETURN_VISIT_GAP_MS,
  createInstallOfferStore, dismiss, parseState, recordEngagement, recordVisit, shouldOffer,
} from "../../lib/install-timing";

const minute = 60 * 1000;
const start = Date.UTC(2026, 11, 1);

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
}

test("a first visit offers nothing; coming back after a quiet gap does", () => {
  const first = recordVisit(EMPTY_STATE, start);
  expect(shouldOffer(first, start)).toBe(false);
  // Moving between pages keeps the same visit going.
  const samePageRun = recordVisit(recordVisit(first, start + 10 * minute), start + 35 * minute);
  expect(samePageRun.visits).toBe(1);
  const back = recordVisit(samePageRun, start + 35 * minute + RETURN_VISIT_GAP_MS);
  expect(back.visits).toBe(2);
  expect(shouldOffer(back, start + 35 * minute + RETURN_VISIT_GAP_MS)).toBe(true);
});

test("joining a group, voting or creating an account offers at once, each counted once", () => {
  for (const trigger of ["joined-group", "voted", "account-created"] as const) {
    const state = recordEngagement(recordVisit(EMPTY_STATE, start), trigger);
    expect(shouldOffer(state, start)).toBe(true);
    expect(recordEngagement(state, trigger)).toBe(state);
  }
});

test("a dismissed offer stays away for the cooldown, then returns", () => {
  const engaged = recordEngagement(EMPTY_STATE, "voted");
  const dismissed = dismiss(engaged, start);
  expect(shouldOffer(dismissed, start + DISMISS_COOLDOWN_MS - 1)).toBe(false);
  expect(shouldOffer(dismissed, start + DISMISS_COOLDOWN_MS)).toBe(true);
});

test("stored state survives tampering and unknown triggers", () => {
  expect(parseState(null)).toEqual(EMPTY_STATE);
  expect(parseState("not json")).toEqual(EMPTY_STATE);
  expect(parseState(JSON.stringify({ visits: "9", engaged: ["voted", "hacked"], dismissedAt: 5 })))
    .toEqual({ visits: 0, lastVisit: null, engaged: ["voted"], dismissedAt: 5 });
});

test("the store persists changes, tells listeners and returns a stable snapshot", () => {
  const storage = memoryStorage();
  let now = start;
  const store = createInstallOfferStore(() => storage, () => now);
  let calls = 0;
  const unsubscribe = store.subscribe(() => calls++);
  store.visit();
  expect(store.read()).toBe(store.read());
  expect(store.offered()).toBe(false);
  store.engage("joined-group");
  expect(store.offered()).toBe(true);
  store.dismiss();
  expect(store.offered()).toBe(false);
  now += DISMISS_COOLDOWN_MS;
  expect(store.offered()).toBe(true);
  expect(JSON.parse(storage.getItem(INSTALL_OFFER_KEY)!)).toMatchObject({ visits: 1, engaged: ["joined-group"], dismissedAt: start });
  expect(calls).toBe(3);
  unsubscribe();
  store.visit();
  expect(calls).toBe(3);
});

test("without storage the offer never appears", () => {
  const store = createInstallOfferStore(() => ({
    getItem: () => { throw new Error("blocked"); },
    setItem: () => { throw new Error("blocked"); },
  }), () => start);
  store.engage("voted");
  expect(store.offered()).toBe(false);
});
