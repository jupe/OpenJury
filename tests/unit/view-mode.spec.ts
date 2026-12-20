import { expect, test } from "@playwright/test";
import { createViewModeStore, effectiveGroupRole, VIEW_AS_MEMBER_KEY } from "../../lib/view-mode";

function memoryStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}

test("member view is off by default, persists when switched, and tells listeners at once", () => {
  const storage = memoryStorage();
  const store = createViewModeStore(() => storage);
  const seen: boolean[] = [];
  const unsubscribe = store.subscribe(() => seen.push(store.read()));
  expect(store.read()).toBe(false);
  store.set(true);
  expect(storage.getItem(VIEW_AS_MEMBER_KEY)).toBe("1");
  // A new page load reads the stored choice.
  expect(createViewModeStore(() => storage).read()).toBe(true);
  store.set(false);
  expect(storage.getItem(VIEW_AS_MEMBER_KEY)).toBeNull();
  unsubscribe();
  store.set(true);
  expect(seen).toEqual([true, false]);
});

test("another tab's switch reaches this tab, other keys do not", () => {
  const storage = memoryStorage();
  const events = new EventTarget();
  const store = createViewModeStore(() => storage, events as unknown as Window);
  let calls = 0;
  const unsubscribe = store.subscribe(() => { calls++; });
  const storageEvent = (key: string | null) => Object.assign(new Event("storage"), { key });
  events.dispatchEvent(storageEvent("openjury:locale"));
  events.dispatchEvent(storageEvent(VIEW_AS_MEMBER_KEY));
  events.dispatchEvent(storageEvent(null));
  expect(calls).toBe(2);
  unsubscribe();
  events.dispatchEvent(storageEvent(VIEW_AS_MEMBER_KEY));
  expect(calls).toBe(2);
});

test("unavailable storage leaves member view off instead of failing", () => {
  const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => {} };
  const store = createViewModeStore(() => broken);
  expect(() => store.set(true)).not.toThrow();
  expect(store.read()).toBe(false);
  expect(createViewModeStore(() => undefined).read()).toBe(false);
});

test("only the viewer's admin role becomes member, and only in member view", () => {
  expect(effectiveGroupRole("admin", true)).toBe("member");
  expect(effectiveGroupRole("admin", false)).toBe("admin");
  expect(effectiveGroupRole("member", true)).toBe("member");
  expect(effectiveGroupRole(null, true)).toBeNull();
  expect(effectiveGroupRole(undefined, false)).toBeNull();
});
