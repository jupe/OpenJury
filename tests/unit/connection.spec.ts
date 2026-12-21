import { expect, test } from "@playwright/test";
import {
  FIRST_CHECK_MS, PROBE_BACKOFF_MS, createConnectionMonitor, isReachableStatus, trackHeartbeat, trackedFetch,
} from "../../lib/connection";

// Loading the matchers and Response is a one-off cost; pay it before the timed tests.
test.beforeAll(async () => {
  expect(new Response(null, { status: 204 }).status).toEqual(204);
  await expect(Promise.reject(new Error("warm-up"))).rejects.toThrow("warm-up");
});

/** A monitor on a fake clock: timers run only when the test advances time. */
function harness() {
  let now = 0;
  let nextId = 0;
  let visible = true;
  let online = true;
  const timers = new Map<number, { at: number; run: () => void }>();
  const probes: Array<(reachable: boolean) => void> = [];
  const monitor = createConnectionMonitor({
    setTimeout: (run, ms) => { timers.set(++nextId, { at: now + ms, run }); return nextId; },
    clearTimeout: (id) => { timers.delete(id as number); },
    isVisible: () => visible,
    isOnline: () => online,
    probe: () => new Promise<boolean>((resolve) => { probes.push(resolve); }),
  });
  const reconnects: number[] = [];
  monitor.onReconnect(() => reconnects.push(now));
  return {
    monitor,
    reconnects,
    probes,
    pendingTimers: () => [...timers.values()].map((timer) => timer.at - now),
    setVisible(value: boolean) { visible = value; monitor.visibilityChanged(); },
    setOnline(value: boolean) { online = value; },
    /** Moves the clock forward, firing due timers in order. */
    advance(ms: number) {
      const until = now + ms;
      for (;;) {
        const due = [...timers.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
        if (!due) break;
        timers.delete(due[0]);
        now = due[1].at;
        due[1].run();
      }
      now = until;
    },
    /** Answers the oldest pending probe and lets its outcome settle. */
    async answer(reachable: boolean) {
      probes.shift()!(reachable);
      await Promise.resolve(); await Promise.resolve();
    },
  };
}

test("responses keep the connection, gateway errors and network failures count against it", () => {
  for (const status of [200, 204, 400, 401, 404, 500]) expect(isReachableStatus(status)).toBe(true);
  for (const status of [0, 502, 503, 504]) expect(isReachableStatus(status)).toBe(false);
});

test("one failure is a blip, two in a row are offline, and any answer recovers with one reconnect event", () => {
  const { monitor, reconnects } = harness();
  expect(monitor.getSnapshot()).toEqual({ state: "checking", browserOffline: false, reconnecting: false });
  monitor.reportSuccess();
  expect(monitor.getSnapshot().state).toBe("connected");
  // The first contact is not a recovery.
  expect(reconnects).toEqual([]);
  monitor.reportFailure();
  expect(monitor.getSnapshot()).toMatchObject({ state: "checking", reconnecting: true });
  monitor.reportSuccess();
  expect(reconnects).toEqual([]);
  monitor.reportFailure();
  monitor.reportFailure();
  expect(monitor.getSnapshot().state).toBe("offline");
  monitor.reportSuccess();
  monitor.reportSuccess();
  expect(monitor.getSnapshot().state).toBe("connected");
  expect(reconnects).toHaveLength(1);
});

test("probes retry with growing waits while visible, pause while hidden, and stop once connected", async () => {
  const h = harness();
  h.monitor.reportFailure();
  h.monitor.reportFailure();
  const waits: number[] = [];
  for (let attempt = 0; attempt < 5; attempt++) {
    waits.push(Math.min(...h.pendingTimers()));
    h.advance(waits.at(-1)!);
    expect(h.probes).toHaveLength(1);
    await h.answer(false);
  }
  // The second failure set the first wait; later ones grow to the maximum.
  expect(waits).toEqual([PROBE_BACKOFF_MS[1], PROBE_BACKOFF_MS[2], PROBE_BACKOFF_MS[3], PROBE_BACKOFF_MS[3], PROBE_BACKOFF_MS[3]]);
  h.setVisible(false);
  expect(h.pendingTimers()).toEqual([]);
  h.advance(10 * 60_000);
  expect(h.probes).toHaveLength(0);
  // Coming back checks at once.
  h.setVisible(true);
  expect(h.probes).toHaveLength(1);
  await h.answer(true);
  expect(h.monitor.getSnapshot().state).toBe("connected");
  expect(h.reconnects).toHaveLength(1);
  expect(h.pendingTimers()).toEqual([]);
});

test("the browser going offline is immediate; coming online checks the server before saying connected", async () => {
  const h = harness();
  h.monitor.reportSuccess();
  h.setOnline(false);
  h.monitor.browserOffline();
  expect(h.monitor.getSnapshot()).toEqual({ state: "offline", browserOffline: true, reconnecting: true });
  // An answer still in flight when the network went does not count as being back.
  h.monitor.reportSuccess();
  expect(h.monitor.getSnapshot().state).toBe("offline");
  h.setOnline(true);
  h.monitor.browserOnline();
  expect(h.monitor.getSnapshot()).toMatchObject({ state: "offline", browserOffline: false });
  expect(h.probes).toHaveLength(1);
  await h.answer(true);
  expect(h.monitor.getSnapshot().state).toBe("connected");
  expect(h.reconnects).toHaveLength(1);
});

test("a quiet page is settled by one probe; traffic first makes it unnecessary; Try now probes at once", async () => {
  const quiet = harness();
  quiet.monitor.start();
  quiet.advance(FIRST_CHECK_MS);
  expect(quiet.probes).toHaveLength(1);
  await quiet.answer(true);
  expect(quiet.monitor.getSnapshot().state).toBe("connected");

  const busy = harness();
  busy.monitor.start();
  busy.monitor.reportSuccess();
  busy.advance(FIRST_CHECK_MS);
  expect(busy.probes).toHaveLength(0);

  busy.monitor.reportFailure();
  busy.monitor.reportFailure();
  void busy.monitor.retryNow();
  expect(busy.probes).toHaveLength(1);
  // A second press while a probe is out does not stack another.
  void busy.monitor.retryNow();
  expect(busy.probes).toHaveLength(1);
});

test("demo mode has no server: nothing changes its state or schedules probes", () => {
  const h = harness();
  h.monitor.setDemo();
  h.monitor.reportFailure();
  h.monitor.reportFailure();
  h.monitor.browserOffline();
  h.monitor.start();
  expect(h.monitor.getSnapshot().state).toBe("demo");
  expect(h.pendingTimers()).toEqual([]);
});

test("tracked fetches report answers and failures, but not cancelled requests", async () => {
  const outcomes: string[] = [];
  const monitor = {
    reportSuccess: () => outcomes.push("ok"), reportFailure: () => outcomes.push("fail"),
    browserOffline: () => outcomes.push("device offline"),
  } as unknown as Parameters<typeof trackedFetch>[0];
  const responses: Array<Response | Error> = [new Response("", { status: 404 }), new Response("", { status: 503 }),
    new TypeError("Failed to fetch"), Object.assign(new Error("aborted"), { name: "AbortError" })];
  const fetcher = trackedFetch(monitor, async () => {
    const next = responses.shift()!;
    if (next instanceof Error) throw next;
    return next;
  });
  expect((await fetcher("https://db.example/rest/v1/x")).status).toBe(404);
  expect((await fetcher("https://db.example/rest/v1/x")).status).toBe(503);
  await expect(fetcher("https://db.example/rest/v1/x")).rejects.toThrow("Failed to fetch");
  await expect(fetcher("https://db.example/rest/v1/x")).rejects.toThrow("aborted");
  expect(outcomes).toEqual(["ok", "fail", "fail"]);

  // Without any network, a failed request says so at once.
  outcomes.length = 0;
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", { value: { onLine: false }, configurable: true });
  try {
    await expect(trackedFetch(monitor, async () => { throw new TypeError("Failed to fetch"); })("https://db.example/")).rejects.toThrow();
  } finally {
    if (original) Object.defineProperty(globalThis, "navigator", original);
    else delete (globalThis as { navigator?: unknown }).navigator;
  }
  expect(outcomes).toEqual(["device offline"]);

  outcomes.length = 0;
  const heartbeat = trackHeartbeat(monitor);
  for (const status of ["sent", "ok", "error", "timeout", "disconnected"]) heartbeat(status);
  expect(outcomes).toEqual(["ok", "ok", "fail"]);
});
