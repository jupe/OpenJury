"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { connection, watchBrowserConnection, type ConnectionSnapshot } from "@/lib/connection";
import { supabaseConfig } from "@/lib/supabase";
import { useLocale } from "@/lib/i18n";

/** How long the server may be unreachable before the banner says so; blips stay quiet. */
const BANNER_DELAY_MS = 3_000;
const RECONNECTED_MS = 4_000;
const serverSnapshot: ConnectionSnapshot = { state: "checking", browserOffline: false, reconnecting: false };

export function useConnection() {
  return useSyncExternalStore(connection.subscribe, connection.getSnapshot, () => serverSnapshot);
}

function label({ state, reconnecting }: ConnectionSnapshot) {
  if (state === "connected") return "Connected to the server";
  if (state === "offline") return "No connection to the server";
  if (state === "demo") return "Demo: data stays in this browser";
  return reconnecting ? "Reconnecting…" : "Connecting to the server…";
}

const dotStyles: Record<ConnectionSnapshot["state"], string> = {
  connected: "bg-emerald-500",
  checking: "bg-amber-500 motion-safe:animate-pulse",
  offline: "bg-red-600",
  demo: "bg-slate-400",
};

/** Starts the monitor: without a configured backend the app always runs the in-browser demo. */
function useStartConnection() {
  useEffect(() => {
    watchBrowserConnection();
    if (supabaseConfig()) connection.start();
    else connection.setDemo();
  }, []);
}

/** The header's always-visible dot: green connected, amber connecting, red offline, grey demo. */
export function ConnectionDot() {
  const { t } = useLocale();
  const snapshot = useConnection();
  useStartConnection();
  const text = t(label(snapshot));
  return (
    <span className="group relative inline-flex">
      <span
        role="img"
        tabIndex={0}
        aria-label={text}
        title={text}
        data-state={snapshot.state}
        className="connection-dot flex h-8 min-w-8 cursor-help items-center justify-center gap-1.5 rounded-full px-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600"
      >
        <span aria-hidden className={`block h-2.5 w-2.5 rounded-full ${dotStyles[snapshot.state]}`} />
        {snapshot.state === "demo" && <span aria-hidden className="text-xs font-semibold text-slate-600">{t("Demo")}</span>}
      </span>
      <span
        aria-hidden
        className="pointer-events-none absolute top-full right-0 z-30 mt-1.5 w-max max-w-56 rounded-lg bg-slate-900 px-2.5 py-1.5 text-xs font-medium text-white opacity-0 shadow-lg transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
      >
        {text}
      </span>
    </span>
  );
}

/**
 * Says so under the header when the server cannot be reached, offering a
 * retry, and briefly confirms when it is back. The message is a polite live
 * region, so screen readers hear changes without losing their place.
 */
export function ConnectionBanner() {
  const { t } = useLocale();
  const snapshot = useConnection();
  const offline = snapshot.state === "offline";
  const [delayed, setDelayed] = useState(false);
  const [reconnected, setReconnected] = useState(false);

  useEffect(() => {
    if (!offline) return;
    const timer = window.setTimeout(() => setDelayed(true), BANNER_DELAY_MS);
    return () => { window.clearTimeout(timer); setDelayed(false); };
  }, [offline]);

  useEffect(() => {
    let timer: number | undefined;
    const stop = connection.onReconnect(() => {
      setReconnected(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setReconnected(false), RECONNECTED_MS);
    });
    return () => { stop(); window.clearTimeout(timer); };
  }, []);

  const showOffline = offline && (snapshot.browserOffline || delayed);
  const message = showOffline
    ? t(snapshot.browserOffline
      ? "You are offline. Changes won't be saved until the connection is back."
      : "No connection to the server. Changes won't be saved until it is back. Retrying…")
    : reconnected && snapshot.state === "connected" ? t("Connected again") : "";

  return (
    <div className={message ? `connection-banner ${showOffline ? "is-offline" : "is-reconnected"}` : undefined}>
      <div className={message ? "mx-auto flex max-w-5xl flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 sm:px-6" : undefined}>
        {/* A plain polite live region: pages keep their own role="status" messages unambiguous. */}
        <p aria-live="polite" aria-atomic="true" data-connection-message className={message ? "min-w-0 flex-[1_1_14rem] text-sm font-medium" : "sr-only"}>{message}</p>
        {showOffline && (
          <button
            type="button"
            onClick={() => void connection.retryNow()}
            className="min-h-11 cursor-pointer rounded-xl border border-current px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2"
          >
            {t("Try now")}
          </button>
        )}
      </div>
    </div>
  );
}
