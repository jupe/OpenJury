"use client";

import { useEffect, useState } from "react";
import { useAuth } from "@/components/AuthBoundary";
import Button from "@/components/Button";
import Card from "@/components/Card";
import { useLocale } from "@/lib/i18n";
import { isHomeScreen, isIOS, PUSH_OWNER_KEY } from "@/lib/push-client";
import {
  beginAttempt, endAttempt, obtainSubscription, onPushChanged, pushBusy, removePush, saveFailed, saveSucceeded, within,
} from "@/lib/push-coordinator";

type Availability = "loading" | "demo" | "install" | "unsupported" | "unconfigured" | "ready";

// How long the permission request may take before the button gives an answer
// instead of staying on "Updating…".
const PERMISSION_WAIT = 30_000;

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

  // An attempt started on an earlier card, e.g. before navigating back here,
  // can finish while this one is shown, and so can a removal: show what they
  // left on the device.
  useEffect(() => {
    if (!registration) return;
    let active = true;
    let latest = 0;
    const refresh = () => {
      const look = ++latest;
      void registration.pushManager.getSubscription().then((subscription) => {
        // Only the latest look counts: an earlier one may have seen what a removal took away.
        if (active && look === latest) {
          setEnabled(Boolean(subscription && localStorage.getItem(PUSH_OWNER_KEY) === session.user.id));
        }
      }, () => {});
    };
    const stop = onPushChanged(refresh);
    // Something may have finished after the first look and before listening began.
    refresh();
    return () => {
      active = false;
      stop();
    };
  }, [registration, session.user.id]);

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
    beginAttempt();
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
      const registered = await obtainSubscription(registration, key);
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
      saveSucceeded(registered);
      setEnabled(true);
    } catch {
      // Removed once no attempt is in flight, unless another attempt, e.g.
      // after navigating back here, holds, saved or adopts it meanwhile.
      if (subscription) saveFailed(subscription);
      setMessage(step === "permission"
        ? (isIOS() ? "No answer to the notification request. Please try again."
          : "No answer to the notification request. If the address bar shows a bell, tap it and allow notifications, then try again.")
        : step === "subscribe"
          ? (isIOS() ? "This device could not register for notifications. Check that OpenJury may send notifications in Settings → Notifications, then try again."
            : "This device could not register for notifications. Check that the browser may send notifications in the phone's settings, then try again.")
          : "Unable to enable notifications. Please try again.");
    } finally {
      endAttempt();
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
      await removePush(data.session.access_token);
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
    ready: enabled ? "Notifications are enabled on this device." : "Receive notifications when submissions open, voting opens, or results are published, and reminders from group admins. Group admins also hear about new members, entries and votes.",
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
