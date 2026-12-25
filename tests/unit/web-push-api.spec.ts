import { expect, test } from "@playwright/test";
import { GET, POST as subscribe, DELETE } from "../../app/api/push/subscriptions/route";
import { POST as drain } from "../../app/api/competitions/[competitionId]/push/route";
import { POST as dispatch } from "../../app/api/push/dispatch/route";
import { POST as publishUpdates } from "../../app/api/announcements/publish/route";
import { updateNotes } from "../../lib/whats-new";
import { groupAdminNotification, membershipNotification, notification, pushSender, validEndpoint, validSubscription } from "../../lib/web-push";

test.describe.configure({ mode: "serial" });
const competitionId = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const keys = pushSender.generateVAPIDKeys();
const subscription = { endpoint: "https://web.push.apple.com/private-device-token",
  keys: { p256dh: keys.publicKey, auth: Buffer.alloc(16, 1).toString("base64url") } };
const env = {
  SUPABASE_URL: "https://backend.example.com", SUPABASE_ANON_KEY: "public-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-test-key", WEB_PUSH_PUBLIC_KEY: keys.publicKey,
  WEB_PUSH_PRIVATE_KEY: keys.privateKey, WEB_PUSH_SUBJECT: "mailto:admin@example.com",
  WEB_PUSH_DISPATCH_SECRET: "test-only-dispatch-secret-of-at-least-32-characters",
};
let previous: Record<string, string | undefined>;
let originalFetch: typeof fetch;
let originalSend: typeof pushSender.sendNotification;
let calls: { path: string; headers: Headers; body: Record<string, unknown> }[];
let rpcError: string | null;
let authStatus: number;
let providerStatus: number;
let active: boolean;
let claimed: boolean;
let complete: boolean;
let ack: boolean;
let claimError: boolean;
let deliveries: number;
let payload: Record<string, unknown>;
let extraClaims: number;
let clockOffset: number;
let originalNow: typeof Date.now;
let scheduled: boolean;
let dispatcherListCalls: number;
let membershipQueued: number;
let membershipActive: boolean;
let membershipFinished: string[];
let membershipRow: Record<string, unknown>;
let adminRow: Record<string, unknown> | null;
let adminFinished: string[];
let announcementQueued: boolean;
let announcementFinished: string[];
let publicationFails: boolean;
let deletedMedia: string[];
let storageFails: boolean;
let originalError: typeof console.error;
let logs: unknown[];

function mock() {
  previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  calls = []; rpcError = null; authStatus = 200; providerStatus = 201;
  active = true; claimed = false; complete = true; ack = true; claimError = false; deliveries = 0;
  extraClaims = 0; clockOffset = 0; originalNow = Date.now;
  scheduled = false; dispatcherListCalls = 0;
  membershipQueued = 0; membershipActive = true; membershipFinished = []; membershipRow = {};
  adminRow = null; adminFinished = [];
  announcementQueued = false; announcementFinished = []; publicationFails = false;
  deletedMedia = []; storageFails = false; logs = [];
  originalError = console.error;
  console.error = (...line) => { logs.push(...line); };
  originalSend = pushSender.sendNotification;
  pushSender.sendNotification = async (sub, body, options) => {
    deliveries++;
    expect(sub).toEqual(subscription);
    expect(options?.vapidDetails).toEqual({ subject: env.WEB_PUSH_SUBJECT,
      publicKey: keys.publicKey, privateKey: keys.privateKey });
    expect(options?.timeout).toBeLessThanOrEqual(5000);
    payload = JSON.parse(String(body));
    if (providerStatus !== 201) throw { statusCode: providerStatus };
    return { statusCode: 201, body: "", headers: {} };
  };
  originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const path = new URL(input instanceof Request ? input.url : String(input)).pathname;
    const call = { path, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body || "{}")) };
    calls.push(call);
    if (path === "/auth/v1/user") return Response.json(authStatus === 200 ? { id, aud: "authenticated" }
      : { message: "Invalid session" }, { status: authStatus });
    const rpc = path.split("/").pop();
    if (["authorize_competition_push", "save_my_push_subscription", "delete_my_push_subscription"].includes(rpc!)) {
      return rpcError ? Response.json({ code: rpcError, message: "Private detail" }, { status: 400 })
        : new Response(null, { status: 204 });
    }
    if (["process_remote_competition_deadlines", "process_scheduled_competition_publications"].includes(rpc!)) {
      scheduled = true;
      expect(call.headers.get("apikey")).toBe(env.SUPABASE_SERVICE_ROLE_KEY);
      return Response.json(1);
    }
    if (rpc === "get_deleted_competition_media") return Response.json(deletedMedia.map((name) => ({ name })));
    if (path === "/storage/v1/object/competition-submissions") {
      expect(init?.method).toBe("DELETE");
      expect(call.headers.get("apikey")).toBe(env.SUPABASE_SERVICE_ROLE_KEY);
      if (storageFails) return Response.json({ message: "Private storage error" }, { status: 500 });
      const names = call.body.prefixes as string[];
      deletedMedia = deletedMedia.filter((name) => !names.includes(name));
      return Response.json([]);
    }
    if (rpc === "pending_competition_push_dispatch") {
      dispatcherListCalls++;
      return Response.json(dispatcherListCalls === 1 ? [{ competition_id: competitionId }] : []);
    }
    if (rpc === "all_competition_push_sent") return Response.json(complete);
    if (rpc === "claim_membership_push") {
      expect(call.headers.get("apikey")).toBe(env.SUPABASE_SERVICE_ROLE_KEY);
      if (membershipQueued <= 0) return Response.json([]);
      membershipQueued--;
      return Response.json([{ id, claim_token: id, kind: "invited", locale: "fi", subscription,
        group_id: competitionId, group_name: "Baking club", ...membershipRow }]);
    }
    if (rpc === "membership_push_claim_active") return Response.json(membershipActive);
    if (rpc === "finish_membership_push") {
      membershipFinished.push(String(call.body.p_outcome));
      return Response.json(true);
    }
    if (rpc === "all_membership_push_sent") return Response.json(membershipQueued === 0);
    if (rpc === "claim_group_admin_push") {
      expect(call.headers.get("apikey")).toBe(env.SUPABASE_SERVICE_ROLE_KEY);
      const row = adminRow;
      adminRow = null;
      return Response.json(row ? [{ id, claim_token: id, locale: "fi", subscription, group_id: id, group_name: "Leipojat", ...row }] : []);
    }
    if (rpc === "group_admin_push_claim_active") return Response.json(active);
    if (rpc === "finish_group_admin_push") {
      adminFinished.push(String(call.body.p_outcome));
      return Response.json(true);
    }
    if (rpc === "all_group_admin_push_sent") return Response.json(true);
    if (rpc === "publish_app_announcement") {
      expect(call.headers.get("apikey")).toBe(env.SUPABASE_SERVICE_ROLE_KEY);
      return publicationFails ? Response.json({ code: "XX000", message: "Private detail" }, { status: 500 }) : Response.json(true);
    }
    if (rpc === "claim_announcement_push") {
      if (!announcementQueued) return Response.json([]);
      announcementQueued = false;
      return Response.json([{ id, claim_token: id, announcement_id: "2026-12-20-test", title: "Uusi toiminto",
        locale: "fi", subscription }]);
    }
    if (rpc === "announcement_push_claim_active") return Response.json(active);
    if (rpc === "finish_announcement_push") {
      announcementFinished.push(String(call.body.p_outcome));
      return Response.json(ack);
    }
    if (rpc === "all_announcement_push_sent") return Response.json(true);
    expect(scheduled || calls.some((item) => item.path.endsWith("/authorize_competition_push"))).toBe(true);
    expect(call.headers.get("apikey")).toBe(env.SUPABASE_SERVICE_ROLE_KEY);
    if (rpc === "claim_competition_push") {
      if (claimError) return Response.json({ message: "Private failure" }, { status: 500 });
      if (claimed && extraClaims <= 0) return Response.json([]);
      if (claimed) extraClaims--;
      claimed = true;
      return Response.json([{ id, claim_token: id, event_id: id, phase: "voting", locale: "fi", subscription,
        competition_name: "Summer Photo Contest" }]);
    }
    if (rpc === "competition_push_claim_active") return Response.json(active);
    if (rpc === "finish_competition_push") {
      if (clockOffset) clockOffset = 24_000;
      return Response.json(ack);
    }
    if (rpc === "competition_push_sent") return Response.json(complete);
    throw new Error(`Unexpected upstream ${path}`);
  };
}

function restore() {
  globalThis.fetch = originalFetch;
  console.error = originalError;
  pushSender.sendNotification = originalSend;
  Date.now = originalNow;
  for (const name of Object.keys(env)) {
    if (previous[name] === undefined) delete process.env[name];
    else process.env[name] = previous[name];
  }
}

test.beforeEach(mock);
test.afterEach(restore);
// The first call into a route loads and compiles its code paths (~50 ms); pay
// for that once per worker here, where it does not count towards a test's budget.
test.beforeAll(async () => {
  mock();
  try {
    await send();
    await subscribe(request({ subscription, locale: "en" }));
    await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET));
  } finally {
    restore();
  }
});

function request(body?: unknown, token = "session") {
  return new Request("https://jury.example.com/api/push/subscriptions", {
    method: "POST", headers: { "content-type": "application/json",
      ...(token ? { authorization: ["Bearer", token].join(" ") } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
function send(token = "session", target = competitionId) {
  return drain(request(undefined, token), { params: Promise.resolve({ competitionId: target }) });
}

test("update publication rejects ordinary sessions and ignores request-supplied content", async () => {
  expect((await publishUpdates(request())).status).toBe(401);
  expect(calls).toEqual([]);
  const response = await publishUpdates(request({ notify: true, title: "Untrusted" }, env.WEB_PUSH_DISPATCH_SECRET));
  expect(await response.json()).toEqual({ published: true });
  expect(calls.map((call) => call.body)).toEqual(updateNotes.map((note) => ({
    p_id: note.id, p_notify: note.notify, p_title_en: note.en.title, p_title_fi: note.fi.title,
  })));
});

test("publication reports backend failure without leaking private details", async () => {
  publicationFails = true;
  const response = await publishUpdates(request(undefined, env.WEB_PUSH_DISPATCH_SECRET));
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: "Unable to publish updates" });
});

test("dispatcher delivers localized app announcements that open What's new", async () => {
  claimed = true;
  announcementQueued = true;
  const response = await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET));
  expect(await response.json()).toEqual({ notificationsSent: true });
  expect(payload).toEqual({ title: "OpenJury", body: "Uutta: Uusi toiminto", url: "/whats-new",
    tag: "openjury-announcement-2026-12-20-test" });
  expect(announcementFinished).toEqual(["sent"]);
});

test("transient announcement delivery failures remain pending", async () => {
  claimed = true; announcementQueued = true; providerStatus = 503;
  const response = await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET));
  expect(await response.json()).toEqual({ notificationsSent: false });
  expect(announcementFinished).toEqual(["retry"]);
});

test("announcement delivery prunes expired subscriptions", async () => {
  claimed = true; announcementQueued = true; providerStatus = 410;
  await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET));
  expect(announcementFinished).toEqual(["expired"]);
});

test("announcement delivery does not send a stale claim", async () => {
  claimed = true; announcementQueued = true; active = false;
  await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET));
  expect(deliveries).toBe(0);
  expect(announcementFinished).toEqual(["skipped"]);
});

test("public key response is no-store and never exposes private configuration", async () => {
  const response = GET();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ publicKey: keys.publicKey });
  delete process.env.WEB_PUSH_PUBLIC_KEY;
  expect(GET().status).toBe(503);
  process.env.WEB_PUSH_PUBLIC_KEY = "invalid";
  expect(GET().status).toBe(503);
  process.env.WEB_PUSH_PUBLIC_KEY = keys.publicKey;
  for (const name of ["WEB_PUSH_PRIVATE_KEY", "WEB_PUSH_SUBJECT", "SUPABASE_SERVICE_ROLE_KEY"]) {
    const value = process.env[name];
    delete process.env[name];
    expect(GET().status).toBe(503);
    process.env[name] = value;
  }
  expect(calls).toEqual([]);
});

test("registration requires delivery configuration but disabling remains available", async () => {
  for (const name of ["WEB_PUSH_PRIVATE_KEY", "WEB_PUSH_SUBJECT", "SUPABASE_SERVICE_ROLE_KEY"]) {
    const value = process.env[name];
    delete process.env[name];
    expect(GET().status).toBe(503);
    expect((await subscribe(request({ subscription, locale: "en" }))).status).toBe(503);
    expect(await (await DELETE(request({ endpoint: subscription.endpoint }))).json()).toEqual({ subscribed: false });
    process.env[name] = value;
  }
});

test("rejects SSRF destinations, URL tricks, and invalid or noncanonical keys", () => {
  for (const endpoint of [
    "http://web.push.apple.com/x", "https://127.0.0.1/x", "https://push.apple.com/x",
    "https://web.push.apple.com.evil.test/x", "https://evilpush.apple.com/x",
    "https://user@web.push.apple.com/x", "https://web.push.apple.com:8443/x",
    "https://web.push.apple.com/x#", "https://web.push.apple.com/x#fragment",
    "https://web.push.apple.com\\@evil.test/x", "https://web.push.apple.com/",
    "https://web.push.apple.com/" + "x".repeat(2048),
    "https://fcm.googleapis.com.evil.test/fcm/send/x", "https://evil.fcm.googleapis.com/fcm/send/x",
    "https://user@fcm.googleapis.com/fcm/send/x", "https://fcm.googleapis.com:8443/fcm/send/x",
    "http://fcm.googleapis.com/fcm/send/x", "https://fcm.googleapis.com/fcm/send/",
    "https://fcm.googleapis.com/other/x", "https://fcm.googleapis.com/wp/x#fragment",
    "https://fcm.googleapis.com/fcm/send/x?url=http://127.0.0.1",
  ]) expect(validEndpoint(endpoint), endpoint).toBe(false);
  expect(validEndpoint("https://eu.push.apple.com/device?token=abc")).toBe(true);
  expect(validSubscription(subscription)).toBe(true);
  for (const p256dh of ["x", keys.publicKey + "=", Buffer.alloc(65, 4).toString("base64url")]) {
    expect(validSubscription({ ...subscription, keys: { ...subscription.keys, p256dh } })).toBe(false);
  }
  for (const auth of ["x", subscription.keys.auth + "=", subscription.keys.auth.slice(0, -1) + "B"]) {
    expect(validSubscription({ ...subscription, keys: { ...subscription.keys, auth } })).toBe(false);
  }
});

for (const path of ["fcm/send", "wp"]) {
  test(`Android ${path} subscriptions register, deliver and disable using the same VAPID configuration`, async () => {
    const originalEndpoint = subscription.endpoint;
    subscription.endpoint = `https://fcm.googleapis.com/${path}/private-device-token`;
    try {
      expect(validSubscription(subscription)).toBe(true);
      expect((await subscribe(request({ subscription, locale: "fi" }))).status).toBe(200);
      expect(calls.find((call) => call.path.endsWith("/save_my_push_subscription"))?.body.p_endpoint).toBe(subscription.endpoint);
      expect((await send()).status).toBe(200);
      expect(deliveries).toBe(1);
      expect(payload.url).toBe(`/competition/${competitionId}`);
      expect((await DELETE(request({ endpoint: subscription.endpoint }))).status).toBe(200);
    } finally {
      subscription.endpoint = originalEndpoint;
    }
  });
}

test("subscription mutations authenticate and use caller-scoped RPCs without service reads", async () => {
  expect(await (await subscribe(request({ subscription, locale: "fi" }))).json()).toEqual({ subscribed: true });
  expect(await (await DELETE(request({ subscription: { endpoint: subscription.endpoint } }))).json()).toEqual({ subscribed: false });
  expect(await (await DELETE(request({ endpoint: subscription.endpoint }))).json()).toEqual({ subscribed: false });
  const saves = calls.filter((call) => call.path.endsWith("/save_my_push_subscription"));
  expect(saves[0].body).toEqual({ p_endpoint: subscription.endpoint, p_p256dh: keys.publicKey,
    p_auth: subscription.keys.auth, p_locale: "fi" });
  for (const call of calls) {
    expect(call.headers.get("apikey")).toBe(env.SUPABASE_ANON_KEY);
    expect(call.headers.get("authorization")).toBe(["Bearer", "session"].join(" "));
  }
});

test("malformed bodies and unauthenticated subscriptions do not access upstream", async () => {
  expect((await subscribe(request({ subscription, locale: "en" }, ""))).status).toBe(401);
  for (const body of [null, {}, { subscription, locale: "sv" }, { subscription, locale: ["en"] },
    { subscription: { ...subscription, endpoint: "https://evil.test/x" }, locale: "en" }]) {
    expect((await subscribe(request(body))).status).toBe(400);
  }
  expect((await subscribe(request({ text: "x".repeat(5000) }))).status).toBe(400);
  expect(calls).toEqual([]);
});

test("subscription auth, owner conflicts, cap and database errors map safely", async () => {
  authStatus = 401;
  expect((await subscribe(request({ subscription, locale: "en" }))).status).toBe(401);
  authStatus = 200;
  for (const [code, status] of [["23505", 409], ["54000", 429], ["42501", 403], ["22023", 400], ["XX000", 502]] as const) {
    rpcError = code;
    const response = await subscribe(request({ subscription, locale: "en" }));
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain("Private");
  }
});

test("drain rejects invalid auth, configuration, IDs and non-admins before any service read", async () => {
  expect((await send("")).status).toBe(401);
  expect((await send("session", "bad")).status).toBe(400);
  process.env.WEB_PUSH_PRIVATE_KEY = pushSender.generateVAPIDKeys().privateKey;
  expect((await send()).status).toBe(503);
  process.env.WEB_PUSH_PRIVATE_KEY = keys.privateKey;
  authStatus = 401;
  expect((await send()).status).toBe(401);
  authStatus = 200; rpcError = "42501";
  expect((await send()).status).toBe(403);
  expect(calls.every((call) => call.headers.get("apikey") === env.SUPABASE_ANON_KEY)).toBe(true);
  expect(deliveries).toBe(0);
});

test("authorized drain delivers competition-specific localized payload and acknowledges the lease", async () => {
  expect(await (await send()).json()).toEqual({ notificationsSent: true });
  expect(payload).toEqual(notification(competitionId, id, "voting", "fi", "Summer Photo Contest"));
  expect(payload).toMatchObject({ title: "OpenJury", body: "Summer Photo Contest: Äänestys on nyt avoinna.",
    url: `/competition/${competitionId}` });
  expect(calls.find((call) => call.path.endsWith("/finish_competition_push"))?.body).toEqual({
    p_id: id, p_claim_token: id, p_outcome: "sent",
  });

});

test("all phase messages identify the competition and preserve localization and navigation", () => {
  const messages = {
    submission: { en: "Submissions are now open.", fi: "Osallistuminen on nyt avoinna." },
    voting: { en: "Voting is now open.", fi: "Äänestys on nyt avoinna." },
    results_published: { en: "Competition results are now available.", fi: "Kilpailun tulokset ovat nyt saatavilla." },
  };
  for (const [phase, translations] of Object.entries(messages)) {
    for (const locale of ["en", "fi"] as const) {
      expect(notification(competitionId, id, phase, locale, "Kesäkuvat")).toEqual({
        title: "OpenJury", body: `Kesäkuvat: ${translations[locale]}`,
        url: `/competition/${competitionId}`, tag: `openjury-${competitionId}-${id}`,
      });
    }
  }
});

test("notification names are concise single-line text with safe legacy fallbacks", () => {
  expect(notification(competitionId, id, "submission", "en", "  Summer\n Photo\t Contest  ").body)
    .toBe("Summer Photo Contest: Submissions are now open.");
  expect(notification(competitionId, id, "submission", "en", "📷".repeat(81)).body)
    .toBe(`${"📷".repeat(79)}…: Submissions are now open.`);
  for (const name of [undefined, "", " \n\t "]) {
    expect(notification(competitionId, id, "voting", "en", name).body).toBe("Voting is now open.");
  }
  expect(notification(competitionId, id, "voting", "sv", "Contest").body).toBe("Contest: Voting is now open.");
  expect(() => notification("invalid", id, "voting", "en", "Contest")).toThrow("Invalid notification");
  expect(() => notification(competitionId, id, "draft", "en", "Contest")).toThrow("Invalid notification");
});

for (const status of [404, 410, 429, 500]) {
  test(`provider status ${status} ${status === 404 || status === 410 ? "prunes the expired device" : "retries delivery"}`, async () => {
    providerStatus = status;
    expect(await (await send()).json()).toEqual({ notificationsSent: status === 404 || status === 410 });
    expect(calls.find((call) => call.path.endsWith("/finish_competition_push"))?.body.p_outcome)
      .toBe(status === 404 || status === 410 ? "expired" : "retry");
  });
}

test("revoked membership skips delivery", async () => {
  active = false;
  expect(await (await send()).json()).toEqual({ notificationsSent: true });
  expect(deliveries).toBe(0);
  expect(calls.filter((call) => call.path.endsWith("/finish_competition_push")).at(-1)?.body.p_outcome).toBe("skipped");
});

test("claim failures, lost acknowledgements and pending leases preserve retry outcomes", async () => {
  claimError = true;
  expect(await (await send()).json()).toEqual({ notificationsSent: false });
  claimError = false; ack = false;
  expect(await (await send()).json()).toEqual({ notificationsSent: false });
  ack = true; complete = false;
  expect(await (await send()).json()).toEqual({ notificationsSent: false });
  expect(deliveries).toBe(1);
});

test("drain bounds delivery count and request time while preserving pending work", {
  annotation: { type: "budget", description: "150ms: drives the real 50-delivery cap, 150 RPCs through supabase-js" },
}, async () => {
  extraClaims = 100; complete = false;
  expect(await (await send()).json()).toEqual({ notificationsSent: false });
  expect(deliveries).toBe(50);
  const now = originalNow();
  claimed = false; deliveries = 0; clockOffset = 1;
  Date.now = () => now + clockOffset;
  expect(await (await send()).json()).toEqual({ notificationsSent: false });
  expect(deliveries).toBe(1);
});

test("scheduled dispatcher rejects invalid secrets before service reads", async () => {
  expect((await dispatch(request(undefined, "invalid"))).status).toBe(401);
  expect((await dispatch(request(undefined, ""))).status).toBe(401);
  process.env.WEB_PUSH_DISPATCH_SECRET = "";
  expect((await dispatch(request(undefined, "invalid"))).status).toBe(503);
  expect(calls).toEqual([]);
});

test("scheduled dispatcher advances due phases and publications then delivers without user access", async () => {
  expect(await (await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET))).json()).toEqual({ notificationsSent: true });
  expect(calls.slice(0, 3).map((call) => call.path.split("/").pop())).toEqual([
    "process_remote_competition_deadlines", "process_scheduled_competition_publications", "pending_competition_push_dispatch",
  ]);
  expect(calls.every((call) => call.headers.get("apikey") === env.SUPABASE_SERVICE_ROLE_KEY)).toBe(true);
  expect(calls.some((call) => call.path === "/auth/v1/user")).toBe(false);
  expect(deliveries).toBe(1);
});

const removals = () => calls.filter((call) => call.path.startsWith("/storage/"));

test("scheduled dispatcher removes the files of deleted competitions in batches", async () => {
  deletedMedia = Array.from({ length: 101 }, (_, index) => `${competitionId}/${id}/${index}.jpg`);
  expect(await (await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET))).json()).toEqual({ notificationsSent: true });
  expect(removals().map((call) => (call.body.prefixes as string[]).length)).toEqual([100, 1]);
  expect(deletedMedia).toEqual([]);
});

test("scheduled dispatcher retries failed file removal without failing notifications or logging names", async () => {
  deletedMedia = [`${competitionId}/${id}/private.jpg`];
  storageFails = true;
  expect(await (await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET))).json()).toEqual({ notificationsSent: true });
  expect(logs).toHaveLength(1);
  expect(JSON.stringify(logs)).not.toMatch(/private/i);
  storageFails = false;
  await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET));
  expect(deletedMedia).toEqual([]);
});

test("scheduled dispatcher removes no files when none are left behind", async () => {
  await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET));
  expect(removals()).toEqual([]);
});

test("scheduled dispatcher also delivers membership notifications", async () => {
  membershipQueued = 1;
  expect(await (await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET))).json()).toEqual({ notificationsSent: true });
  expect(deliveries).toBe(2);
  expect(payload).toEqual({
    title: "OpenJury", body: "Sinut kutsuttiin ryhmään “Baking club”. Hyväksy tai hylkää kutsu OpenJuryssa.",
    url: "/dashboard", tag: `openjury-membership-${id}`,
  });
  expect(membershipFinished).toEqual(["sent"]);
});

test("scheduled dispatcher skips stale membership notifications", async () => {
  // An invitation answered or withdrawn meanwhile is skipped, not delivered.
  membershipQueued = 1; membershipActive = false;
  await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET));
  expect(deliveries).toBe(1);
  expect(membershipFinished).toEqual(["skipped"]);
});

test("newcomers are invited by push to the competition still open in their new group", async () => {
  membershipQueued = 1;
  membershipRow = { kind: "competitions_open", open_count: 1, competition_id: competitionId,
    competition_name: "Joulukuva", competition_status: "voting" };
  await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET));
  expect(payload).toEqual({
    title: "OpenJury", body: "Kilpailun “Joulukuva” äänestys on käynnissä: tule äänestämään.",
    url: `/competition/${competitionId}`, tag: `openjury-membership-${id}`,
  });
  expect(membershipFinished).toEqual(["sent"]);
});

test("newcomer notifications name one competition, count several, and join an addition's push", () => {
  const open = { count: 1, id: competitionId, name: "Joulukuva", status: "submission" };
  expect(membershipNotification(id, competitionId, "competitions_open", "en", "Baking club", open)).toEqual({
    title: "OpenJury", body: "“Joulukuva” in “Baking club” is open for entries: take part or join the audience.",
    url: `/competition/${competitionId}`, tag: `openjury-membership-${id}`,
  });
  expect(membershipNotification(id, competitionId, "competitions_open", "fi", "Baking club", open).body)
    .toBe("Kilpailu “Joulukuva” ryhmässä “Baking club” on avoinna: osallistu tai liity yleisöön.");
  expect(membershipNotification(id, competitionId, "competitions_open", "en", "Baking club", { ...open, status: "voting" }).body)
    .toBe("Voting is open in “Joulukuva”: come and vote.");
  expect(membershipNotification(id, competitionId, "competitions_open", "fi", "Baking club", { count: 3 })).toMatchObject({
    body: "Ryhmässä “Baking club” on 3 avointa kilpailua: osallistu mukaan.", url: "/competitions",
  });
  // A platform admin's addition is one push, naming what is open.
  expect(membershipNotification(id, competitionId, "added", "en", "Baking club", { ...open, status: "voting" })).toMatchObject({
    body: "You were added to “Baking club”. Voting is open in “Joulukuva”: come and vote.",
    url: `/competition/${competitionId}`,
  });
  expect(membershipNotification(id, competitionId, "invited", "en", "Baking club", open).body)
    .toBe("You were invited to “Baking club”. Open OpenJury to accept or decline.");
  // Nothing to join, a bad id, or a phase that no longer admits newcomers is not a notification.
  for (const nothing of [{ count: 0 }, { ...open, id: "not-an-id" }, { ...open, status: "review_pending" }]) {
    expect(() => membershipNotification(id, competitionId, "competitions_open", "en", "Baking club", nothing)).toThrow();
  }
});

test("membership notifications open the group or the dashboard in the subscriber's language", () => {
  expect(membershipNotification(id, competitionId, "added", "en", "  Baking   club ")).toEqual({
    title: "OpenJury", body: "You were added to “Baking club”.", url: `/group/${competitionId}`, tag: `openjury-membership-${id}`,
  });
  expect(membershipNotification(id, competitionId, "invited", "en").body)
    .toBe("You were invited to a group. Open OpenJury to accept or decline.");
  expect(membershipNotification(id, competitionId, "added", "fi", "x".repeat(100)).body).toMatch(/^Sinut lisättiin ryhmään “x{79}…”\.$/);
  expect(() => membershipNotification(id, competitionId, "removed", "en")).toThrow();
  expect(() => membershipNotification("not-an-id", competitionId, "added", "en")).toThrow();
});

test("scheduled dispatcher tells group admins how many votes are missing", async () => {
  adminRow = { kind: "vote", competition_id: competitionId, competition_name: "Joulukakku", event_count: 1, done_count: 3, total_count: 8 };
  expect(await (await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET))).json()).toEqual({ notificationsSent: true });
  expect(payload).toEqual({
    title: "OpenJury", body: "Joulukakku: uusi ääni annettu, 5/8 puuttuu.",
    url: `/competition/${competitionId}`, tag: `openjury-admin-${id}`, renotify: true,
  });
  expect(adminFinished).toEqual(["sent"]);
});

test("group admin news that is stale, fails or meets a dead device is settled accordingly", async () => {
  const row = { kind: "member", event_count: 1, total_count: 12 };
  // The competition push of the same run is claimed already, so only the admin's one is delivered.
  claimed = true;
  adminRow = row; active = false;
  await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET));
  expect(deliveries).toBe(0);
  active = true;
  for (providerStatus of [503, 410]) {
    adminRow = row;
    await dispatch(request(undefined, env.WEB_PUSH_DISPATCH_SECRET));
  }
  expect(adminFinished).toEqual(["skipped", "retry", "expired"]);
});

test("group admin notifications summarize what happened in the admin's language", () => {
  const group = { id, group_id: competitionId, group_name: " Leipojat ", event_count: 1 };
  const competition = { ...group, competition_id: competitionId, competition_name: "Joulukakku", done_count: 5, total_count: 8 };
  const both = (news: Omit<Parameters<typeof groupAdminNotification>[0], "locale">) =>
    ["fi", "en"].map((locale) => groupAdminNotification({ ...news, locale }).body);
  expect(both({ ...group, kind: "member", total_count: 12 })).toEqual([
    "Leipojat: uusi jäsen liittyi, jäseniä nyt 12.", "Leipojat: a new member joined, 12 members now."]);
  expect(both({ ...group, kind: "member", event_count: 3, total_count: 12 })).toEqual([
    "Leipojat: 3 uutta jäsentä liittyi, jäseniä nyt 12.", "Leipojat: 3 new members joined, 12 members now."]);
  expect(both({ ...group, kind: "join_request", total_count: 1 })).toEqual([
    "Leipojat: 1 liittymispyyntö odottaa hyväksyntää.", "Leipojat: 1 join request is waiting for approval."]);
  expect(both({ ...group, kind: "join_request", total_count: 2 })).toEqual([
    "Leipojat: 2 liittymispyyntöä odottaa hyväksyntää.", "Leipojat: 2 join requests are waiting for approval."]);
  expect(both({ ...competition, kind: "entry" })).toEqual([
    "Joulukakku: uusi ehdotus, 3/8 puuttuu.", "Joulukakku: new entry, 3/8 missing."]);
  expect(both({ ...competition, kind: "entry", event_count: 2, done_count: 8 })).toEqual([
    "Joulukakku: 2 uutta ehdotusta, kaikki ehdotukset saatu.", "Joulukakku: 2 new entries, all entries are in."]);
  expect(both({ ...competition, kind: "vote", event_count: 3, done_count: 6 })).toEqual([
    "Joulukakku: 3 uutta ääntä annettu, 2/8 puuttuu.", "Joulukakku: 3 new votes, 2/8 missing."]);
  expect(both({ ...competition, kind: "vote", done_count: 8 })).toEqual([
    "Joulukakku: uusi ääni annettu, kaikki ovat äänestäneet.", "Joulukakku: new vote, everyone has voted."]);
  expect(both({ ...competition, kind: "voting_closed" })).toEqual([
    "Joulukakku: äänestys päättyi, 5/8 äänesti. Tarkista tulokset.", "Joulukakku: voting has ended, 5/8 voted. Review the results."]);
  expect(both({ ...competition, kind: "results_withdrawn" })[0]).toBe("Joulukakku: tulokset palautettiin tarkistettavaksi.");
  expect(both({ ...competition, kind: "returned_to_draft" })[0]).toBe("Joulukakku: kilpailu palautettiin luonnokseksi.");
  expect(groupAdminNotification({ ...group, kind: "member", locale: "fi" }).url).toBe(`/group/${competitionId}`);
  for (const invalid of [{ ...group, kind: "vote" }, { ...competition, kind: "member" }, { ...competition, kind: "constructor" }, { ...competition, kind: "vote", id: "x" }]) {
    expect(() => groupAdminNotification({ ...invalid, locale: "fi" })).toThrow();
  }
});
