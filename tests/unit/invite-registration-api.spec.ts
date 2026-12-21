import { expect, test } from "@playwright/test";
import { POST as register } from "../../app/api/invite/[token]/register/route";
import { POST as setPassword } from "../../app/api/account/password/route";
import { resetRateLimits } from "../../lib/rate-limit";

test.describe.configure({ mode: "serial" });

const token = "a".repeat(64);
const userId = "22222222-2222-4222-8222-222222222222";
const groupId = "11111111-1111-4111-8111-111111111111";
const env = {
  SUPABASE_URL: "https://backend.example.com",
  SUPABASE_ANON_KEY: "public-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "private-service-test-key",
};
let previous: Record<string, string | undefined>;
let originalFetch: typeof fetch;
let calls: Array<{ method: string; path: string; body: Record<string, unknown>; auth: string | null }>;
let previewRows: unknown[];
let createStatus: number;
let joinError: string | null;
let joinStatus: string;
let platformAdmin: boolean;
let targetEmail: string;
let logs: string[];
let originalLog: typeof console.info;
let originalError: typeof console.error;

function mock() {
  previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  resetRateLimits();
  calls = [];
  previewRows = [{ group_name: "Club", expires_at: "2026-12-31T00:00:00Z" }];
  createStatus = 200;
  joinError = null;
  joinStatus = "joined";
  platformAdmin = true;
  targetEmail = "robin@users.openjury.invalid";
  logs = [];
  originalLog = console.info;
  originalError = console.error;
  console.info = (line: string) => { logs.push(line); };
  console.error = (line: string) => { logs.push(line); };
  originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method || "GET";
    const headers = new Headers(init?.headers);
    calls.push({ method, path: url.pathname, body: JSON.parse(String(init?.body || "{}")), auth: headers.get("authorization") });
    if (url.pathname === "/rest/v1/rpc/get_invite_preview") return Response.json(previewRows);
    if (url.pathname === "/auth/v1/admin/users" && method === "POST") {
      return createStatus === 200 ? Response.json({ id: userId, email: "robin@users.openjury.invalid" })
        : Response.json({ code: "email_exists", msg: "A user with this email address has already been registered" }, { status: createStatus });
    }
    if (url.pathname === `/auth/v1/admin/users/${userId}` && method === "DELETE") return Response.json({});
    if (url.pathname === `/auth/v1/admin/users/${userId}` && method === "GET") return Response.json({ id: userId, email: targetEmail });
    if (url.pathname === `/auth/v1/admin/users/${userId}` && method === "PUT") return Response.json({ id: userId, email: targetEmail });
    if (url.pathname === "/rest/v1/rpc/register_invited_account") {
      return joinError ? Response.json({ code: joinError, message: "Private detail" }, { status: 400 })
        : Response.json([{ group_id: groupId, status: joinStatus }]);
    }
    if (url.pathname === "/auth/v1/user") return Response.json({ id: "admin", aud: "authenticated" });
    if (url.pathname === "/rest/v1/rpc/is_platform_admin") return Response.json(platformAdmin);
    if (url.pathname === "/rest/v1/rpc/get_account_username") {
      return Response.json(targetEmail.endsWith("@users.openjury.invalid") ? targetEmail.split("@")[0] : null);
    }
    throw new Error(`Unexpected upstream: ${method} ${url}`);
  };
}

function restore() {
  globalThis.fetch = originalFetch;
  console.info = originalLog;
  console.error = originalError;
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
    await registration();
    await passwordRequest({ userId: "00000000-0000-4000-8000-000000000000", password: "correct horse" });
  } finally {
    restore();
  }
});

function registration(body: unknown = { username: " Robin.Park ", password: "correct horse", displayName: "  Robin   Park " },
  invite = token, address = "198.51.100.7") {
  return register(new Request(`https://jury.example.com/api/invite/${invite}/register`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-forwarded-for": `203.0.113.9, ${address}` },
    body: typeof body === "string" ? body : JSON.stringify(body),
  }), { params: Promise.resolve({ token: invite }) });
}

test("rejects invalid tokens and fields before any upstream call", async () => {
  expect((await registration(undefined, "not-a-token")).status).toBe(404);
  expect((await registration("{")).status).toBe(400);
  for (const body of [
    { username: "robin", password: "correct horse", displayName: "" },
    { username: "robin", password: "correct horse", displayName: "x".repeat(81) },
    { username: "robin", password: "correct horse", displayName: "<script>" },
    { username: "ro", password: "correct horse", displayName: "Robin" },
    { username: "-robin", password: "correct horse", displayName: "Robin" },
    { username: "rob..in", password: "correct horse", displayName: "Robin" },
    { username: "robin@example.com", password: "correct horse", displayName: "Robin" },
    { username: "robin", password: "short", displayName: "Robin" },
    { username: "robin", password: "x".repeat(73), displayName: "Robin" },
  ]) {
    expect((await registration(body)).status).toBe(400);
  }
  expect(calls).toEqual([]);
});

test("creates a confirmed username account and joins the group with the service role", async () => {
  const response = await registration();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ registered: true, groupId, pending: false });
  const create = calls.find((call) => call.path === "/auth/v1/admin/users")!;
  expect(create.body).toMatchObject({
    email: "robin.park@users.openjury.invalid", password: "correct horse", email_confirm: true,
    user_metadata: { display_name: "Robin Park", username: "robin.park" },
  });
  expect(create.auth).toBe(["Bearer", env.SUPABASE_SERVICE_ROLE_KEY].join(" "));
  expect(calls.find((call) => call.path === "/rest/v1/rpc/register_invited_account")!.body)
    .toEqual({ p_token: token, p_user_id: userId, p_username: "robin.park" });
  const logged = logs.join("\n");
  for (const secret of [token, "correct horse", "robin.park"]) expect(logged).not.toContain(secret);
});

test("links that need approval leave the new account waiting", async () => {
  joinStatus = "pending";
  const response = await registration();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ registered: true, groupId, pending: true });
  expect(calls.some((call) => call.method === "DELETE")).toBe(false);
});

test("expired links, taken usernames, and failed joins leave no account behind", async () => {
  previewRows = [];
  expect((await registration()).status).toBe(404);
  expect(calls.some((call) => call.path === "/auth/v1/admin/users")).toBe(false);

  previewRows = [{ group_name: "Club", expires_at: "2026-12-31T00:00:00Z" }];
  createStatus = 422;
  const taken = await registration();
  expect(taken.status).toBe(409);
  expect(await taken.json()).toEqual({ error: "This username is already taken." });

  createStatus = 200;
  for (const [code, status] of [["P0001", 409], ["22023", 404], ["XX000", 502]] as const) {
    calls = [];
    joinError = code;
    const response = await registration();
    expect(response.status).toBe(status);
    expect(await response.text()).not.toContain("Private");
    expect(calls.some((call) => call.method === "DELETE" && call.path === `/auth/v1/admin/users/${userId}`)).toBe(true);
  }
});

test("limits attempts per connecting address and needs the service role", {
  annotation: { type: "budget", description: "40ms: drives the real 30-attempt limit through the route" },
}, async () => {
  createStatus = 422;
  for (let attempt = 0; attempt < 30; attempt++) expect((await registration()).status).toBe(409);
  expect((await registration()).status).toBe(429);
  // The spoofable first X-Forwarded-For entry does not decide the limit.
  expect((await registration(undefined, token, "198.51.100.8")).status).toBe(409);

  resetRateLimits();
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  expect((await registration()).status).toBe(503);
});

function passwordRequest(body: unknown, session = "admin-session") {
  return setPassword(new Request("https://jury.example.com/api/account/password", {
    method: "POST",
    headers: { "content-type": "application/json", ...(session ? { authorization: ["Bearer", session].join(" ") } : {}) },
    body: JSON.stringify(body),
  }));
}

test("platform admins set passwords only for username accounts", async () => {
  expect((await passwordRequest({ userId, password: "new secret pw" }, "")).status).toBe(401);
  expect((await passwordRequest({ userId: "nope", password: "new secret pw" })).status).toBe(400);
  expect((await passwordRequest({ userId, password: "short" })).status).toBe(400);
  expect(calls).toEqual([]);

  platformAdmin = false;
  expect((await passwordRequest({ userId, password: "new secret pw" })).status).toBe(403);
  expect(calls.some((call) => call.method === "PUT")).toBe(false);

  platformAdmin = true;
  targetEmail = "person@example.com";
  expect((await passwordRequest({ userId, password: "new secret pw" })).status).toBe(409);
  expect(calls.some((call) => call.method === "PUT")).toBe(false);

  targetEmail = "robin@users.openjury.invalid";
  const response = await passwordRequest({ userId, password: "new secret pw" });
  expect(response.status).toBe(200);
  const update = calls.find((call) => call.method === "PUT")!;
  // The owner must replace an admin-set password at their next sign-in.
  expect(update.body).toEqual({ password: "new secret pw", app_metadata: { must_change_password: true } });
  expect(update.auth).toBe(["Bearer", env.SUPABASE_SERVICE_ROLE_KEY].join(" "));
});
