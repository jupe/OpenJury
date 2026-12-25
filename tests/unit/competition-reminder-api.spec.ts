import { expect, test } from "@playwright/test";
import { GET, POST } from "../../app/api/competitions/[competitionId]/remind/route";
import { POST as dispatch } from "../../app/api/push/dispatch/route";
import { reminderEmail } from "../../lib/email-text";
import { mailer } from "../../lib/mailer";
import { timers } from "../../lib/timers";
import { notification, pushSender } from "../../lib/web-push";

test.describe.configure({ mode: "serial" });

const competitionId = "11111111-1111-4111-8111-111111111111";
const id = "22222222-2222-4222-8222-222222222222";
const keys = pushSender.generateVAPIDKeys();
const push = { WEB_PUSH_PUBLIC_KEY: keys.publicKey, WEB_PUSH_PRIVATE_KEY: keys.privateKey, WEB_PUSH_SUBJECT: "mailto:admin@example.com" };
const env: Record<string, string> = {
  SUPABASE_URL: "https://backend.example.com", SUPABASE_ANON_KEY: "public-test-key", SUPABASE_SERVICE_ROLE_KEY: "service-test-key",
  WEB_PUSH_DISPATCH_SECRET: "test-only-dispatch-secret-of-at-least-32-characters",
  SMTP_HOST: "smtp.example.com", SMTP_PORT: "587", SMTP_USER: "jury@example.com", SMTP_PASS: "private-password",
  SMTP_ADMIN_EMAIL: "jury@example.com", APP_URL: "https://jury.example.com", ...push,
};
const status = { phase: "voting", push_count: 1, email_count: 2, unreachable_count: 0, next_allowed_at: null, pending: false };

let previous: Record<string, string | undefined>;
let original: { fetch: typeof fetch; send: typeof pushSender.sendNotification; transport: typeof mailer.createTransport; now: typeof Date.now; sleep: typeof timers.sleep; error: typeof console.error };
let calls: { rpc: string; key: string | null; body: Record<string, unknown> }[];
let mails: { to: string[]; subject: string; text: string; at: number }[];
let pushes: string[];
let emails: number;
let pushQueued: boolean;
let rpcError: string | null;
let mailError: object | null;
let clock: number;
let logs: string[];

function mock() {
  previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  original = { fetch: globalThis.fetch, send: pushSender.sendNotification, transport: mailer.createTransport, now: Date.now, sleep: timers.sleep, error: console.error };
  calls = []; mails = []; pushes = []; logs = []; emails = 2; pushQueued = true; rpcError = null; mailError = null; clock = 0;
  const start = Date.now();
  Date.now = () => start + clock;
  timers.sleep = async (ms) => { clock += ms; };
  console.error = (line) => { logs.push(String(line)); };
  pushSender.sendNotification = async (_, body) => {
    pushes.push(JSON.parse(String(body)).body);
    return { statusCode: 201, body: "", headers: {} };
  };
  mailer.createTransport = () => ({
    async sendMail(message) {
      if (mailError) throw mailError;
      mails.push({ to: message.to, subject: message.subject, text: message.text, at: clock });
      return {};
    },
    close() {},
  });
  globalThis.fetch = async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (path === "/auth/v1/user") return Response.json({ id, aud: "authenticated" });
    const rpc = path.split("/").pop()!;
    calls.push({ rpc, key: new Headers(init?.headers).get("apikey"), body: JSON.parse(String(init?.body || "{}")) });
    if (rpcError && ["queue_competition_reminder", "get_competition_reminder_status", "authorize_competition_push"].includes(rpc)) {
      return Response.json({ code: rpcError, message: "Private detail" }, { status: 400 });
    }
    if (rpc === "claim_competition_push") {
      if (!pushQueued) return Response.json([]);
      pushQueued = false;
      return Response.json([{ id, claim_token: id, event_id: id, phase: "voting", kind: "reminder", locale: "fi", competition_name: "Leivonta",
        subscription: { endpoint: "https://web.push.apple.com/device", keys: { p256dh: keys.publicKey, auth: Buffer.alloc(16, 1).toString("base64url") } } }]);
    }
    if (rpc === "claim_competition_reminder_email") {
      return Response.json(emails-- > 0 ? [{ id, claim_token: id, email: "member@example.com", competition_id: competitionId,
        competition_name: "Leivonta", group_name: "Leipurit", locale: "fi", phase: "voting" }] : []);
    }
    if (["queue_competition_reminder", "get_competition_reminder_status"].includes(rpc)) return Response.json([status]);
    if (["pending_competition_push_dispatch", "claim_membership_push", "claim_group_admin_push", "claim_announcement_push", "get_deleted_competition_media"].includes(rpc)) return Response.json([]);
    return Response.json(true);
  };
}

function restore() {
  globalThis.fetch = original.fetch; pushSender.sendNotification = original.send; mailer.createTransport = original.transport;
  Date.now = original.now; timers.sleep = original.sleep; console.error = original.error;
  for (const [name, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
}

function call(handler: typeof POST, body?: object, token = "session", target = competitionId) {
  return handler(new Request("https://jury.example.com/api", {
    method: body ? "POST" : "GET",
    headers: { ...(token ? { authorization: ["Bearer", token].join(" ") } : {}), "content-type": "application/json" },
    body: body && JSON.stringify(body),
  }), { params: Promise.resolve({ competitionId: target }) });
}

test.beforeEach(mock);
test.afterEach(restore);
// The first call loads and compiles the code paths; pay for that outside the tests' budget.
test.beforeAll(async () => {
  mock();
  try {
    await call(POST, { phase: "voting" });
  } finally {
    restore();
  }
});

test("a reminder is queued as the admin, then pushed and emailed by the service", async () => {
  const response = await call(POST, { phase: "voting" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ queued: true, notificationsSent: true });
  expect(calls[0]).toEqual({ rpc: "queue_competition_reminder", key: env.SUPABASE_ANON_KEY,
    body: { p_competition_id: competitionId, p_phase: "voting", p_push: true, p_email: true } });
  expect(calls.slice(1).every((item) => item.key === env.SUPABASE_SERVICE_ROLE_KEY)).toBe(true);
  expect(pushes).toEqual(["Leivonta: Muistutus: äänesi puuttuu tai on kesken."]);
  expect(mails.map((mail) => mail.to)).toEqual([["member@example.com"], ["member@example.com"]]);
  expect(mails[0].subject).toBe("Muistutus äänestää: Leivonta");
  expect(mails[0].text).toContain(`https://jury.example.com/competition/${competitionId}`);
  // Paced for the SMTP provider.
  expect(mails[1].at - mails[0].at).toBeGreaterThanOrEqual(600);
});

test("the status reports the channels the server is configured for", async () => {
  delete process.env.WEB_PUSH_PRIVATE_KEY;
  const response = await call(GET);
  expect(await response.json()).toEqual(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(calls).toEqual([{ rpc: "get_competition_reminder_status", key: env.SUPABASE_ANON_KEY,
    body: { p_competition_id: competitionId, p_push: false, p_email: true } }]);
});

test("without either channel nothing is queued", async () => {
  delete process.env.WEB_PUSH_PRIVATE_KEY;
  delete process.env.SMTP_HOST;
  expect((await call(POST, { phase: "voting" })).status).toBe(503);
  expect(calls).toEqual([]);
});

test("bad requests and refusals map to clear errors without delivery", async () => {
  expect((await call(POST, { phase: "voting" }, "")).status).toBe(401);
  expect((await call(POST, { phase: "voting" }, "session", "bad-id")).status).toBe(400);
  expect((await call(POST, { phase: "results_published" })).status).toBe(400);
  for (const [code, expected] of [["42501", 403], ["54000", 429], ["55000", 409], ["22023", 409], ["XX000", 502]] as const) {
    rpcError = code;
    const response = await call(POST, { phase: "voting" });
    expect(response.status).toBe(expected);
    expect(await response.text()).not.toContain("Private detail");
  }
  expect([...pushes, ...mails]).toEqual([]);
});

test("a retry delivers the queue without a new reminder", async () => {
  expect(await (await call(POST, { retry: true })).json()).toEqual({ queued: true, notificationsSent: true });
  expect(calls[0].rpc).toBe("authorize_competition_push");
  expect(calls.some((item) => item.rpc === "queue_competition_reminder")).toBe(false);
  expect(mails).toHaveLength(2);
});

test("a mail outage keeps the rest queued, and a refused address is given up", async () => {
  mailError = Object.assign(new Error("Timeout for member@example.com"), { code: "ETIMEDOUT" });
  expect(await (await call(POST, { phase: "voting" })).json()).toEqual({ queued: true, notificationsSent: false });
  const outcomes = () => calls.filter((item) => item.rpc === "finish_competition_reminder_email").map((item) => item.body.p_outcome);
  expect(outcomes()).toEqual(["retry"]);
  calls = []; emails = 2;
  mailError = Object.assign(new Error("No such user"), { code: "EENVELOPE", responseCode: 550 });
  await call(POST, { retry: true });
  expect(outcomes()).toEqual(["failed", "failed"]);
  expect(logs.join()).not.toContain("member@example.com");
});

test("the dispatcher sends waiting reminder emails, also without push keys", async () => {
  delete process.env.WEB_PUSH_PRIVATE_KEY;
  const response = await dispatch(new Request("https://jury.example.com/api/push/dispatch", {
    method: "POST", headers: { authorization: ["Bearer", env.WEB_PUSH_DISPATCH_SECRET].join(" ") },
  }));
  expect(await response.json()).toEqual({ notificationsSent: true });
  expect(calls.find((item) => item.rpc === "claim_competition_reminder_email")?.body).toEqual({});
  expect(mails).toHaveLength(2);
});

test("reminder texts name the task in both languages, on a single-line subject", () => {
  const context = { competition: "Cake\r\nBcc: x", group: "Club", link: "https://jury.example.com/competition/1" };
  expect(reminderEmail("en", "submission", context).subject).toBe("Reminder to take part: Cake Bcc: x");
  expect(reminderEmail("en", "voting", context).text).toContain("your vote is still missing or unfinished");
  expect(reminderEmail("fi", "submission", context).text).toContain("Et ole vielä ilmoittautunut mukaan");
  expect(notification(competitionId, id, "submission", "en", "Cake", "reminder").body)
    .toBe("Cake: Reminder: join the competition or submit your entry.");
  expect(() => notification(competitionId, id, "results_published", "en", "Cake", "reminder")).toThrow();
});
