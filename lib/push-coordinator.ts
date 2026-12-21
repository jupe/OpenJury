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
 * 7. Mounted cards are told whenever an attempt ends, so each shows the
 *    device's state, whichever card started the attempt.
 */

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

const push = {
  inFlight: 0,
  registrations: new Set<Promise<unknown>>(),
  waiting: new Set<Waiter>(),
  orphans: [] as PushSubscription[],
  // Endpoint → attempts that adopted it and are still saving.
  holders: new Map<string, number>(),
  // The endpoint an attempt saved last.
  saved: null as string | null,
  // Removals of orphans, while they run.
  cleanup: null as Promise<unknown> | null,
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
  for (const refresh of [...push.cards]) refresh();
}

/** Calls `refresh` whenever an attempt ends, until the returned function is called. */
export function onAttemptEnded(refresh: () => void) {
  push.cards.add(refresh);
  return () => { push.cards.delete(refresh); };
}

function removeOrphans() {
  if (push.inFlight > 0 || !push.orphans.length) return;
  // A copy of the subscription an attempt saved is kept.
  const removing = push.orphans.filter((orphan) => orphan.endpoint !== push.saved);
  push.orphans = [];
  if (!removing.length) return;
  const cleanup: Promise<unknown> = Promise.all([
    push.cleanup,
    ...removing.map((orphan) => orphan.unsubscribe().catch(() => false)),
  ]).finally(() => {
    if (push.cleanup === cleanup) push.cleanup = null;
  });
  push.cleanup = cleanup;
}

function arrive(subscription: PushSubscription) {
  if (push.waiting.size) {
    for (const waiter of [...push.waiting]) waiter(subscription);
    return;
  }
  push.orphans.push(subscription);
  removeOrphans();
}

function track(registration: Promise<PushSubscription | null>) {
  push.registrations.add(registration);
  void registration.catch(() => null).then((subscription) => {
    push.registrations.delete(registration);
    if (subscription) arrive(subscription);
    else for (const waiter of [...push.waiting]) waiter(null);
  });
}

function hold(subscription: PushSubscription) {
  push.holders.set(subscription.endpoint, (push.holders.get(subscription.endpoint) ?? 0) + 1);
  return subscription;
}

function release(subscription: PushSubscription) {
  const count = (push.holders.get(subscription.endpoint) ?? 1) - 1;
  if (count > 0) push.holders.set(subscription.endpoint, count);
  else push.holders.delete(subscription.endpoint);
}

/** Adopts the browser's subscription for an attempt in flight, registering one if needed. */
export async function obtainSubscription(registration: ServiceWorkerRegistration, key: Uint8Array<ArrayBuffer>) {
  if (push.cleanup) await within(push.cleanup, SUBSCRIBE_WAIT, "subscribe");
  const orphan = push.orphans.pop();
  if (orphan) return hold(orphan);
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
  release(subscription);
  if (push.holders.has(subscription.endpoint) || push.saved === subscription.endpoint) return;
  arrive(subscription);
}
