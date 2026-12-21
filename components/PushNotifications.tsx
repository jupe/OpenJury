"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/components/AuthBoundary";
import Button from "@/components/Button";
import Card from "@/components/Card";
import { useLocale } from "@/lib/i18n";
import { isHomeScreen, isIOS, PUSH_OWNER_KEY, removeDevicePush } from "@/lib/push-client";

type Availability = "loading" | "demo" | "install" | "unsupported" | "unconfigured" | "ready";

/** Waits at most `ms` for a browser step that can hang without an answer. */
function within<T>(step: Promise<T>, ms: number, reason: string) {
  return Promise.race([
    step,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(reason)), ms)),
  ]);
}

// How long each step may take before the button gives an answer instead of
// staying on "Updating…".
const PERMISSION_WAIT = 30_000;
const SUBSCRIBE_WAIT = 20_000;

/*
 * A push registration can outlive the attempt, and the component, that
 * started it, and the browser keeps one subscription for the app, so attempts
 * coordinate here, in module state that survives navigation:
 * - an attempt that gives up leaves its registration pending, and the next
 *   attempt adopts it: whichever of it and the next attempt's own lookup
 *   answers first is saved, and the other is no one's to remove;
 * - a late subscription nobody adopted is removed, but only while no attempt
 *   is in flight; one that starts meanwhile adopts it instead;
 * - an attempt waits for such a removal to finish before it looks up the
 *   subscription, so it never saves one that is being removed;
 * - an attempt that fails to save removes the subscription only while it is
 *   still the latest to adopt it, and a late subscription with the endpoint an
 *   attempt adopted is kept.
 */
const push = {
  attempts: 0,
  inFlight: 0,
  // The attempt that last adopted the browser's subscription, and its endpoint.
  owner: 0,
  adopted: null as string | null,
  // An abandoned registration that has not answered yet.
  pending: null as Promise<PushSubscription | null> | null,
  // A late subscription that no attempt adopted.
  orphan: null as PushSubscription | null,
  // The removal of an orphan, while it runs.
  cleanup: null as Promise<unknown> | null,
};

/** A registration is pending, arrived unadopted, being removed or in progress. */
function pushBusy() {
  return push.inFlight > 0 || !!push.pending || !!push.orphan || !!push.cleanup;
}

function removeOrphan() {
  const orphan = push.orphan;
  if (push.inFlight > 0 || !orphan) return;
  push.orphan = null;
  // The same subscription, adopted by an attempt that ran alongside: keep it.
  if (orphan.endpoint === push.adopted) return;
  const cleanup: Promise<unknown> = orphan.unsubscribe().catch(() => false).finally(() => {
    if (push.cleanup === cleanup) push.cleanup = null;
  });
  push.cleanup = cleanup;
}

/** Leaves a registration for the next attempt to adopt, or to remove once it arrives. */
function abandon(registering: Promise<PushSubscription | null>) {
  push.pending = registering;
  void registering.then((late) => {
    // Adopted by a newer attempt, which owns what arrives.
    if (push.pending !== registering) return;
    push.pending = null;
    if (late) {
      push.orphan = late;
      removeOrphan();
    }
  }, () => {
    if (push.pending === registering) push.pending = null;
  });
}

/** The adopted subscription, or the one found or created now. */
async function obtainSubscription(registration: ServiceWorkerRegistration, key: Uint8Array<ArrayBuffer>, id: number) {
  // A removal in progress finishes first, so the lookup cannot find what it removes.
  if (push.cleanup) await within(push.cleanup, SUBSCRIBE_WAIT, "subscribe");
  let expired = false;
  // Registering with the phone's push service can hang when it is
  // unreachable. Once this attempt gives up it starts no registration.
  const own = registration.pushManager.getSubscription().then((existing) => existing
    ?? (expired ? null : registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key })));
  // An earlier attempt's registration still on its way, or arrived unadopted,
  // is adopted: whichever answers first is the browser's one subscription.
  const earlier = push.pending ?? (push.orphan ? Promise.resolve(push.orphan) : null);
  push.pending = null;
  push.orphan = null;
  const found = (step: Promise<PushSubscription | null>) =>
    step.then((subscription) => subscription ?? Promise.reject(new Error("subscribe")));
  const registering: Promise<PushSubscription | null> = earlier ? Promise.any([found(own), found(earlier)]) : own;
  try {
    const registered = await within(registering, SUBSCRIBE_WAIT, "subscribe");
    if (!registered) throw new Error("subscribe");
    push.owner = id;
    push.adopted = registered.endpoint;
    return registered;
  } catch (reason) {
    expired = true;
    abandon(registering);
    throw reason;
  }
}

export default function PushNotifications() {
  const { client, session } = useAuth();
  const { t, locale } = useLocale();
  const [availability, setAvailability] = useState<Availability>("loading");
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const [publicKey, setPublicKey] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  useEffect(() => {
    let active = true;
    void (async () => {
      let state: Availability = "ready";
      if (session.access_token.startsWith("demo-")) state = "demo";
      else if (isIOS() && !isHomeScreen()) state = "install";
      else if (!isIOS() && !/Android/i.test(navigator.userAgent)) state = "unsupported";
      else if (!window.isSecureContext || !("serviceWorker" in navigator)
        || !("PushManager" in window) || !("Notification" in window)) state = "unsupported";
      if (state !== "ready") {
        if (active) setAvailability(state);
        return;
      }
      try {
        const response = await fetch("/api/push/subscriptions", { signal: AbortSignal.timeout(10_000) });
        const config = await response.json();
        if (!response.ok || typeof config.publicKey !== "string") throw new Error("Unconfigured");
        await navigator.serviceWorker.register("/sw.js", { scope: "/", updateViaCache: "none" });
        const worker = await Promise.race([
          navigator.serviceWorker.ready,
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error("Service worker unavailable")), 10_000)),
        ]);
        const subscription = await worker.pushManager.getSubscription();
        const ownSubscription = localStorage.getItem(PUSH_OWNER_KEY) === session.user.id;
        // Another account's subscription is detached, unless an attempt to
        // enable, perhaps from before navigating here, still handles it.
        if (subscription && !ownSubscription && !pushBusy() && !await subscription.unsubscribe()) {
          throw new Error("Unable to detach previous subscription");
        }
        if (active) {
          setRegistration(worker);
          setPublicKey(config.publicKey);
          setEnabled(Boolean(subscription && ownSubscription));
          setAvailability("ready");
        }
      } catch {
        if (active) setAvailability("unconfigured");
      }
    })();
    return () => { active = false; };
  }, [session.user.id, session.access_token]);

  async function enable() {
    if (!registration || busy) return;
    // Blocked earlier: the browser answers "denied" at once without a prompt,
    // so say where to allow it instead of trying again.
    if (Notification.permission === "denied") {
      setMessage(blockedMessage);
      return;
    }
    // iOS requires requesting permission directly in the button's user gesture.
    // Some Android browsers return a promise; older ones only call back.
    const permission = new Promise<NotificationPermission>((resolve) => {
      const answer = Notification.requestPermission(resolve);
      if (answer) void answer.then(resolve, () => resolve("default"));
    });
    setBusy(true);
    setMessage("");
    const id = ++push.attempts;
    push.inFlight++;
    let subscription: PushSubscription | null = null;
    let step: "permission" | "subscribe" | "save" = "permission";
    try {
      // Chrome on Samsung phones can show only a small bell in the address bar
      // instead of a dialog; the answer then never comes unless it is tapped.
      const answer = await within(permission, PERMISSION_WAIT, "permission");
      if (answer !== "granted") {
        setMessage(answer === "denied" ? blockedMessage
          : "Notifications were not allowed. Check notification settings for this app or browser.");
        return;
      }
      step = "subscribe";
      const key = Uint8Array.from(atob(publicKey.replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0));
      const registered = await obtainSubscription(registration, key, id);
      subscription = registered;
      step = "save";
      const { data, error } = await client.auth.getSession();
      if (error || !data.session) throw new Error("Authentication required");
      const response = await fetch("/api/push/subscriptions", {
        method: "POST",
        headers: { Authorization: ["Bearer", data.session.access_token].join(" "), "Content-Type": "application/json" },
        body: JSON.stringify({ subscription: registered.toJSON(), locale }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) throw new Error("Unable to enable notifications");
      localStorage.setItem(PUSH_OWNER_KEY, session.user.id);
      setEnabled(true);
    } catch {
      // Unless a newer attempt, e.g. after navigating back here, adopted it since.
      if (subscription && push.owner === id) {
        push.adopted = null;
        await subscription.unsubscribe().catch(() => false);
      }
      setMessage(step === "permission"
        ? (isIOS() ? "No answer to the notification request. Please try again."
          : "No answer to the notification request. If the address bar shows a bell, tap it and allow notifications, then try again.")
        : step === "subscribe"
          ? (isIOS() ? "This device could not register for notifications. Check that OpenJury may send notifications in Settings → Notifications, then try again."
            : "This device could not register for notifications. Check that the browser may send notifications in the phone's settings, then try again.")
          : "Unable to enable notifications. Please try again.");
    } finally {
      push.inFlight--;
      removeOrphan();
      setBusy(false);
    }
  }

  async function disable() {
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const { data, error } = await client.auth.getSession();
      if (error || !data.session) throw new Error("Authentication required");
      await removeDevicePush(data.session.access_token);
      setEnabled(false);
    } catch {
      setEnabled(Boolean(await registration?.pushManager.getSubscription()));
      setMessage("Unable to disable notifications. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  // The Home Screen app on iOS has no address bar: its permission lives in Settings.
  const blockedMessage = availability === "ready" && isIOS()
    ? "Notifications are blocked for OpenJury. Allow them in Settings → Notifications → OpenJury, then try again."
    : "Notifications are blocked for OpenJury. Allow them in the browser's site settings (lock icon in the address bar → Permissions → Notifications), then try again.";
  const hints: Record<Availability, string> = {
    loading: "Loading notification settings…",
    demo: "Push notifications are unavailable in the demo.",
    install: "On iOS 16.4 or later, use Share → Add to Home Screen, then open OpenJury from your Home Screen to enable notifications.",
    unsupported: "Notifications require HTTPS and a supported browser: Chrome on Android, or a Home Screen app on iOS 16.4 or later.",
    unconfigured: "Push notifications are not configured or could not be loaded.",
    ready: enabled ? "Notifications are enabled on this device." : "Receive notifications when submissions open, voting opens, or results are published.",
  };
  return (
    <Card title={t("Notifications")}>
      <p role="status">{t(hints[availability])}</p>
      {availability === "ready" && (
        <Button disabled={busy} onClick={() => void (enabled ? disable() : enable())}>
          {t(busy ? "Updating…" : enabled ? "Disable notifications" : "Enable notifications")}
        </Button>
      )}
      {message && <p role="alert">{t(message)}</p>}
    </Card>
  );
}
