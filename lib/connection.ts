/**
 * Whether the backend answers, as the header dot and offline banner show it.
 *
 * Ordinary traffic decides: any response from Supabase (even an error status)
 * means the server is reachable; a network failure or a gateway error
 * (502/503/504) does not. Two failures in a row, or the browser going offline,
 * mean offline. While not connected, a lightweight probe of Auth's health
 * endpoint retries with backoff, only while the page is visible. Nothing is
 * polled while the connection is healthy.
 */

export type ConnectionState = "checking" | "connected" | "offline" | "demo";

export type ConnectionSnapshot = {
  state: ConnectionState;
  /** The browser itself reports no network, so there is no point in waiting to say so. */
  browserOffline: boolean;
  /** A failure has been seen since the last success: "checking" then means reconnecting. */
  reconnecting: boolean;
};

export type ConnectionEnvironment = {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  isVisible: () => boolean;
  /** False when the device reports no network; true when it may have one. */
  isOnline: () => boolean;
  /** Resolves true when the server answered, false when it could not be reached. */
  probe: () => Promise<boolean>;
};

/** Waits between probes while the server cannot be reached. */
export const PROBE_BACKOFF_MS = [5_000, 10_000, 30_000, 60_000];
/** Without any traffic by then, the first state is settled by one probe. */
export const FIRST_CHECK_MS = 3_000;
const FAILURES_UNTIL_OFFLINE = 2;
const GATEWAY_ERRORS = new Set([502, 503, 504]);

export function isReachableStatus(status: number) {
  return status > 0 && !GATEWAY_ERRORS.has(status);
}

export function isAbort(error: unknown) {
  return error instanceof Error && error.name === "AbortError";
}

export function createConnectionMonitor(env: ConnectionEnvironment) {
  let snapshot: ConnectionSnapshot = { state: "checking", browserOffline: false, reconnecting: false };
  let failures = 0;
  let wasOffline = false;
  let backoff = 0;
  let timer: unknown;
  let probing = false;
  let started = false;
  const listeners = new Set<() => void>();
  const reconnectListeners = new Set<() => void>();

  function set(next: Partial<ConnectionSnapshot>) {
    const merged = { ...snapshot, ...next };
    if (merged.state === snapshot.state && merged.browserOffline === snapshot.browserOffline
      && merged.reconnecting === snapshot.reconnecting) return;
    snapshot = merged;
    for (const listener of listeners) listener();
  }

  function cancelProbe() {
    if (timer !== undefined) env.clearTimeout(timer);
    timer = undefined;
  }

  function scheduleProbe(ms: number) {
    cancelProbe();
    if (!env.isVisible()) return;
    timer = env.setTimeout(() => { timer = undefined; void probeNow(); }, ms);
  }

  async function probeNow() {
    if (snapshot.state === "demo" || probing) return;
    cancelProbe();
    probing = true;
    let reachable = false;
    try {
      reachable = await env.probe();
    } catch {
      reachable = false;
    } finally {
      probing = false;
    }
    if (reachable) reportSuccess();
    else reportFailure();
  }

  function reportSuccess() {
    if (snapshot.state === "demo") return;
    // Without a network nothing reaches the server: a late answer is from before it went.
    if (snapshot.browserOffline && !env.isOnline()) return;
    failures = 0;
    backoff = 0;
    cancelProbe();
    const recovered = wasOffline;
    wasOffline = false;
    set({ state: "connected", browserOffline: false, reconnecting: false });
    if (recovered) for (const listener of reconnectListeners) listener();
  }

  function reportFailure() {
    if (snapshot.state === "demo") return;
    failures++;
    if (failures >= FAILURES_UNTIL_OFFLINE) {
      wasOffline = true;
      set({ state: "offline", reconnecting: true });
    } else {
      set({ state: "checking", reconnecting: true });
    }
    // The first probe waits the shortest step; later ones back off.
    scheduleProbe(PROBE_BACKOFF_MS[Math.min(backoff, PROBE_BACKOFF_MS.length - 1)]);
    backoff++;
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    /** Called after the server has come back from being offline, to reload what is shown. */
    onReconnect(listener: () => void) {
      reconnectListeners.add(listener);
      return () => { reconnectListeners.delete(listener); };
    },
    reportSuccess,
    reportFailure,
    /** Settles the first state with one probe if no traffic has done so. */
    start() {
      if (started || snapshot.state === "demo") return;
      started = true;
      if (snapshot.state === "checking" && !snapshot.reconnecting) {
        timer ??= env.setTimeout(() => {
          timer = undefined;
          if (snapshot.state === "checking" && !snapshot.reconnecting) void probeNow();
        }, FIRST_CHECK_MS);
      }
    },
    /** Runs against the in-browser demo database: there is no server to reach. */
    setDemo() {
      cancelProbe();
      failures = 0;
      wasOffline = false;
      set({ state: "demo", browserOffline: false, reconnecting: false });
    },
    browserOffline() {
      if (snapshot.state === "demo") return;
      failures = FAILURES_UNTIL_OFFLINE;
      wasOffline = true;
      set({ state: "offline", browserOffline: true, reconnecting: true });
      scheduleProbe(PROBE_BACKOFF_MS[0]);
    },
    browserOnline() {
      if (snapshot.state === "demo" || snapshot.state === "connected") return;
      set({ browserOffline: false });
      void probeNow();
    },
    /** Pauses probing while hidden; checks at once when the page is shown again. */
    visibilityChanged() {
      if (snapshot.state === "demo" || snapshot.state === "connected") return;
      if (!env.isVisible()) cancelProbe();
      else if (snapshot.reconnecting) void probeNow();
    },
    /** The banner's "Try now". */
    retryNow: () => probeNow(),
  };
}

export type ConnectionMonitor = ReturnType<typeof createConnectionMonitor>;

let healthUrl = "";
let healthKey = "";

const browser = typeof window !== "undefined";

/** The app-wide monitor; inert during server rendering. */
export const connection = createConnectionMonitor({
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  isVisible: () => !browser || document.visibilityState === "visible",
  isOnline: () => !browser || navigator.onLine !== false,
  probe: async () => {
    if (!healthUrl) return false;
    try {
      const response = await fetch(`${healthUrl}/auth/v1/health`, { headers: { apikey: healthKey }, cache: "no-store" });
      return isReachableStatus(response.status);
    } catch {
      return false;
    }
  },
});

/** Where the probe checks the server; set once the backend is known. */
export function configureConnection(url: string, key: string) {
  healthUrl = url.replace(/\/+$/, "");
  healthKey = key;
}

/** A fetch for the Supabase client that reports every outcome to the monitor. */
export function trackedFetch(monitor: ConnectionMonitor, base: typeof fetch = (...args) => fetch(...args)): typeof fetch {
  return async (input, init) => {
    try {
      const response = await base(input, init);
      if (isReachableStatus(response.status)) monitor.reportSuccess();
      else monitor.reportFailure();
      return response;
    } catch (error) {
      // Leaving a page cancels its requests: that says nothing about the server.
      if (isAbort(error) || init?.signal?.aborted) throw error;
      // The device has no network at all: say so at once, whether or not the browser fired "offline".
      if (typeof navigator !== "undefined" && navigator.onLine === false) monitor.browserOffline();
      else monitor.reportFailure();
      throw error;
    }
  };
}

/** Realtime heartbeats: a reply, even an error, means the server answered. */
export function trackHeartbeat(monitor: ConnectionMonitor) {
  return (status: string) => {
    if (status === "ok" || status === "error") monitor.reportSuccess();
    else if (status === "timeout") monitor.reportFailure();
  };
}

let listening = false;

/** Starts watching the browser's network and visibility; safe to call repeatedly. */
export function watchBrowserConnection() {
  if (!browser || listening) return;
  listening = true;
  window.addEventListener("offline", () => connection.browserOffline());
  window.addEventListener("online", () => connection.browserOnline());
  document.addEventListener("visibilitychange", () => connection.visibilityChanged());
  if (navigator.onLine === false) connection.browserOffline();
}
