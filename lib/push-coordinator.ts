/*
 * Coordinates attempts to enable push notifications on this device.
 *
 * A push registration can outlive the attempt, and the card, that started it,
 * and the browser keeps one subscription for the app. So attempts share the
 * state here, in module state that survives navigation.
 *
 * Terms:
 * - an attempt is one press of Enable, from asking permission until its save
 *   settles; it is in flight from beginAttempt() to endAttempt();
 * - a registration is the lookup an attempt starts: getSubscription(), then
 *   subscribe() if there is none;
 * - a subscription arrives when a registration answers with one, or when a
 *   failed save gives up the subscription it adopted;
 * - an orphan is a subscription that arrived while no attempt was waiting.
 *
 * Invariants:
 * 1. Every registration is tracked from its start until it answers, whether or
 *    not the attempt that started it still waits for it.
 * 2. A subscription that arrives goes to every attempt waiting for one, and
 *    each adopts it: it is the browser's one subscription. With no attempt
 *    waiting it becomes an orphan.
 * 3. An attempt is retired once it adopts a subscription or gives up: its own
 *    lookup then starts no registration. One already started stays tracked (1).
 * 4. An attempt holds the subscription it adopted until its save settles. The
 *    coordinator never removes a subscription that an attempt holds or saved:
 *    a failed save gives it up (2) only when no other attempt holds or saved it.
 * 5. Orphans are removed only while no attempt is in flight, since one may still
 *    adopt them: an attempt that starts meanwhile adopts the latest orphan.
 * 6. An attempt waits for removals in progress before it looks up, so it never
 *    adopts a subscription that is being removed.
 * 7. No attempt adopts a subscription whose endpoint was removed after the
 *    registration that brought it, or the attempt that gave it up, started: it
 *    may be gone. It becomes an orphan instead, removed under the rules above.
 * 8. Removing push from the device (disabling, signing out) forgets the saved
 *    endpoint, so a later failed save of it is cleaned up; holders keep theirs.
 * 9. Mounted cards are told whenever an attempt ends or a removal finishes, so
 *    each shows the device's state, whichever card started the attempt.
 */

import { removeDevicePush } from "@/lib/push-client";

/** Waits at most `ms` for a browser step that can hang without an answer. */
export function within<T>(step: Promise<T>, ms: number, reason: string) {
  return Promise.race([
    step,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(reason)), ms)),
  ]);
}

// How long registering may take before the attempt gives up.
export const SUBSCRIBE_WAIT = 20_000;

type Waiter = (subscription: PushSubscription | null) => void;
// `since` is the removal count when the registration that brought it started (7).
type Orphan = { subscription: PushSubscription; since: number };

const push = {
  inFlight: 0,
  registrations: new Set<Promise<unknown>>(),
  waiting: new Set<Waiter>(),
  orphans: [] as Orphan[],
  // Endpoint → attempts that adopted it and are still saving, and the removal
  // count when the first of them adopted it.
  holders: new Map<string, { count: number; since: number }>(),
  // The endpoint an attempt saved last, until push is removed from the device.
  saved: null as string | null,
  // Removals of orphans, while they run.
  cleanup: null as Promise<unknown> | null,
  // How many removals have started, and the count when each endpoint was last removed.
  removals: 0,
  removedAt: new Map<string, number>(),
  cards: new Set<() => void>(),
};

/** A registration is in progress, arrived unadopted, or is being removed. */
export function pushBusy() {
  return push.inFlight > 0 || push.registrations.size > 0 || push.orphans.length > 0 || !!push.cleanup;
}

export function beginAttempt() {
  push.inFlight++;
}

export function endAttempt() {
  push.inFlight--;
  removeOrphans();
  notifyCards();
}

/** Calls `refresh` whenever an attempt ends or a removal finishes, until the returned function is called. */
export function onPushChanged(refresh: () => void) {
  push.cards.add(refresh);
  return () => { push.cards.delete(refresh); };
}

function notifyCards() {
  for (const refresh of [...push.cards]) refresh();
}

function forget(endpoint: string) {
  push.removedAt.set(endpoint, ++push.removals);
  if (push.saved === endpoint) push.saved = null;
}

/** It was removed after the registration that brought it started (7). */
function removedSince({ subscription, since }: Orphan) {
  return (push.removedAt.get(subscription.endpoint) ?? 0) > since;
}

function removeOrphans() {
  if (push.inFlight > 0 || !push.orphans.length) return;
  // A copy of the subscription an attempt saved is kept, and each endpoint is removed once.
  const removing = new Map<string, PushSubscription>();
  for (const { subscription } of push.orphans) {
    if (subscription.endpoint !== push.saved) removing.set(subscription.endpoint, subscription);
  }
  push.orphans = [];
  if (!removing.size) return;
  for (const endpoint of removing.keys()) forget(endpoint);
  const cleanup: Promise<unknown> = Promise.all([
    push.cleanup,
    ...[...removing.values()].map((orphan) => orphan.unsubscribe().catch(() => false)),
  ]).finally(() => {
    if (push.cleanup === cleanup) push.cleanup = null;
    // A card may have looked while the removal ran (9).
    notifyCards();
  });
  push.cleanup = cleanup;
}

function arrive(orphan: Orphan) {
  if (removedSince(orphan)) {
    // Never adopted (7): waiting attempts keep waiting for their own registration.
    for (const waiter of [...push.waiting]) waiter(null);
  } else if (push.waiting.size) {
    for (const waiter of [...push.waiting]) waiter(orphan.subscription);
    return;
  }
  push.orphans.push(orphan);
  removeOrphans();
}

function track(registration: Promise<PushSubscription | null>) {
  const since = push.removals;
  push.registrations.add(registration);
  void registration.catch(() => null).then((subscription) => {
    push.registrations.delete(registration);
    if (subscription) arrive({ subscription, since });
    else for (const waiter of [...push.waiting]) waiter(null);
  });
}

function hold(subscription: PushSubscription) {
  const held = push.holders.get(subscription.endpoint);
  push.holders.set(subscription.endpoint, held
    ? { count: held.count + 1, since: held.since }
    : { count: 1, since: push.removals });
  return subscription;
}

/** Gives up one hold, returning the removal count when the endpoint was adopted. */
function release(subscription: PushSubscription) {
  const held = push.holders.get(subscription.endpoint) ?? { count: 1, since: push.removals };
  if (held.count > 1) push.holders.set(subscription.endpoint, { count: held.count - 1, since: held.since });
  else push.holders.delete(subscription.endpoint);
  return held.since;
}

/** Adopts the browser's subscription for an attempt in flight, registering one if needed. */
export async function obtainSubscription(registration: ServiceWorkerRegistration, key: Uint8Array<ArrayBuffer>) {
  if (push.cleanup) await within(push.cleanup, SUBSCRIBE_WAIT, "subscribe");
  // The latest orphan that may still exist (7); the rest stay to be removed.
  const index = push.orphans.findLastIndex((orphan) => !removedSince(orphan));
  if (index >= 0) return hold(push.orphans.splice(index, 1)[0].subscription);
  let retired = false;
  const arrival = new Promise<PushSubscription>((resolve, reject) => {
    // Adopting and giving up both retire the attempt at once, in the same
    // step, so a subscription arriving next goes to other attempts instead.
    const retire = () => {
      retired = true;
      push.waiting.delete(waiter);
      clearTimeout(timer);
    };
    const waiter: Waiter = (subscription) => {
      if (subscription) {
        retire();
        resolve(hold(subscription));
      } else if (!push.registrations.size) {
        // Every registration answered without one: none can arrive now.
        retire();
        reject(new Error("subscribe"));
      }
    };
    // Registering with the phone's push service can hang when it is unreachable.
    const timer = setTimeout(() => {
      retire();
      reject(new Error("subscribe"));
    }, SUBSCRIBE_WAIT);
    push.waiting.add(waiter);
  });
  track(registration.pushManager.getSubscription().then((existing) => existing
    ?? (retired ? null : registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key }))));
  return arrival;
}

/** The attempt saved the subscription it adopted. */
export function saveSucceeded(subscription: PushSubscription) {
  release(subscription);
  push.saved = subscription.endpoint;
}

/** The attempt could not save the subscription it adopted. */
export function saveFailed(subscription: PushSubscription) {
  const since = release(subscription);
  if (push.holders.has(subscription.endpoint) || push.saved === subscription.endpoint) return;
  arrive({ subscription, since });
}

/** Removes push from this device and the server, e.g. on disabling or signing out. */
export async function removePush(token: string) {
  const endpoint = await removeDevicePush(token);
  // The server no longer has it, or the browser does not (8).
  if (endpoint) forget(endpoint);
  notifyCards();
}
