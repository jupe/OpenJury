import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import { POST as usernameSignIn } from "../../app/api/auth/username-sign-in/route";
import { POST as sendEmailCode, PUT as confirmEmailCode } from "../../app/api/account/email/route";
import { POST as requiredPasswordChange } from "../../app/api/account/password/required/route";
import { mailer } from "../../lib/mailer";
import { resetRateLimits } from "../../lib/rate-limit";

test.describe.configure({ mode: "serial" });

const userId = "22222222-2222-4222-8222-222222222222";
const env = {
  SUPABASE_URL: "https://backend.example.com",
  SUPABASE_ANON_KEY: "public-test-key",
  SUPABASE_SERVICE_ROLE_KEY: "private-service-test-key",
  SMTP_HOST: "smtp.example.com",
  SMTP_ADMIN_EMAIL: "jury@example.com",
};
let previous: Record<string, string | undefined>;
let originalFetch: typeof fetch;
let originalCreateTransport: typeof mailer.createTransport;
let calls: Array<{ method: string; path: string; query: string; body: Record<string, unknown>; auth: string | null }>;
let resolvedEmail: string | null;
let passwordOk: boolean;
let mustChange: boolean;
let startError: string | null;
let confirmResult: Record<string, unknown>;
let sent: Array<{ to: string[]; subject: string; text: string }>;

function mock() {
  previous = Object.fromEntries(Object.keys(env).map((name) => [name, process.env[name]]));
  Object.assign(process.env, env);
  resetRateLimits();
  calls = [];
  resolvedEmail = "robin@example.com";
  passwordOk = true;
  mustChange = true;
  startError = null;
  confirmResult = { status: "ok", email: "robin@example.com" };
  sent = [];
  originalCreateTransport = mailer.createTransport;
  mailer.createTransport = () => ({
    async sendMail(message) { sent.push({ to: message.to, subject: message.subject, text: message.text }); return { messageId: "<id@smtp>" }; },
    close() {},
  });
  originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const method = init?.method || "GET";
    const body = JSON.parse(String(init?.body || "{}"));
    calls.push({ method, path: url.pathname, query: url.search, body, auth: new Headers(init?.headers).get("authorization") });
    if (url.pathname === "/rest/v1/rpc/get_username_sign_in_email") return Response.json(resolvedEmail);
    if (url.pathname === "/auth/v1/token") {
      return passwordOk ? Response.json({
        access_token: "new-access", refresh_token: "new-refresh", token_type: "bearer", expires_in: 3600,
        user: { id: userId, email: body.email, aud: "authenticated" },
      }) : Response.json({ code: "invalid_credentials", msg: "Invalid login credentials" }, { status: 400 });
    }
    if (url.pathname === "/auth/v1/user") {
      return Response.json({ id: userId, aud: "authenticated", app_metadata: { must_change_password: mustChange } });
    }
    if (url.pathname === "/rest/v1/rpc/start_account_email_verification") {
      return startError ? Response.json({ code: startError, message: "Private detail" }, { status: 400 }) : new Response(null, { status: 204 });
    }
    if (url.pathname === "/rest/v1/rpc/confirm_account_email_verification") return Response.json(confirmResult);
    if (url.pathname === `/auth/v1/admin/users/${userId}` && method === "PUT") return Response.json({ id: userId });
    throw new Error(`Unexpected upstream: ${method} ${url}`);
  };
}

function restore() {
  globalThis.fetch = originalFetch;
  mailer.createTransport = originalCreateTransport;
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
    await post(usernameSignIn, "/api/auth/username-sign-in", { username: "robin" }, "POST", "");
    await post(sendEmailCode, "/api/account/email", { email: "robin@example.com" });
    await post(requiredPasswordChange, "/api/account/password/required", { password: "correct horse battery" });
  } finally {
    restore();
  }
});

const post = (handler: (request: Request) => Promise<Response>, path: string, body: unknown, method = "POST", token = "user-session") =>
  handler(new Request(`https://jury.example.com${path}`, {
    method,
    headers: { "content-type": "application/json", "x-forwarded-for": "198.51.100.7",
      ...(token ? { authorization: ["Bearer", token].join(" ") } : {}) },
    body: JSON.stringify(body),
  }));

test("username sign-in resolves the current email on the server and never reveals it", async () => {
  const response = await post(usernameSignIn, "/api/auth/username-sign-in", { username: " Robin ", password: "correct horse" });
  expect(response.status).toBe(200);
  const body = await response.json();
  expect(body).toEqual({ access_token: "new-access", refresh_token: "new-refresh" });
  expect(JSON.stringify(body)).not.toContain("robin@example.com");
  expect(calls[0]).toMatchObject({ path: "/rest/v1/rpc/get_username_sign_in_email", body: { p_username: "robin" },
    auth: ["Bearer", env.SUPABASE_SERVICE_ROLE_KEY].join(" ") });
  expect(calls[1]).toMatchObject({ path: "/auth/v1/token", body: { email: "robin@example.com", password: "correct horse" } });

  // Unknown usernames and wrong passwords look the same.
  resolvedEmail = null;
  const unknown = await post(usernameSignIn, "/api/auth/username-sign-in", { username: "nobody", password: "correct horse" });
  passwordOk = false;
  resolvedEmail = "robin@example.com";
  const wrong = await post(usernameSignIn, "/api/auth/username-sign-in", { username: "robin", password: "nope nope" });
  for (const failure of [unknown, wrong]) {
    expect(failure.status).toBe(400);
    expect(await failure.json()).toEqual({ error: "Invalid login credentials" });
  }
  calls = [];
  expect((await post(usernameSignIn, "/api/auth/username-sign-in", { username: "a", password: "x" })).status).toBe(400);
  expect(calls).toEqual([]);
});

test("username sign-in is rate limited per username and reports missing configuration", async () => {
  passwordOk = false;
  for (let attempt = 0; attempt < 10; attempt++) {
    expect((await post(usernameSignIn, "/api/auth/username-sign-in", { username: "robin", password: "guess guess" })).status).toBe(400);
  }
  expect((await post(usernameSignIn, "/api/auth/username-sign-in", { username: "robin", password: "guess guess" })).status).toBe(429);
  resetRateLimits();
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  expect((await post(usernameSignIn, "/api/auth/username-sign-in", { username: "robin", password: "guess guess" })).status).toBe(503);
});

test("adding an email sends a hashed code and sets the verified address with the service role", async () => {
  expect((await post(sendEmailCode, "/api/account/email", { email: "robin@example.com" }, "POST", "")).status).toBe(401);
  expect((await post(sendEmailCode, "/api/account/email", { email: "nope" })).status).toBe(400);
  const sentResponse = await post(sendEmailCode, "/api/account/email", { email: " Robin@Example.com " });
  expect(sentResponse.status).toBe(200);
  expect(sent).toHaveLength(1);
  expect(sent[0].to).toEqual(["robin@example.com"]);
  // Without a language from the app, the code email is in Finnish.
  expect(sent[0].subject).toBe("Vahvista sähköpostiosoitteesi OpenJuryyn");
  const code = sent[0].text.match(/\b(\d{6})\b/)![1];
  const start = calls.find((call) => call.path === "/rest/v1/rpc/start_account_email_verification")!;
  // Only a hash bound to the account is stored.
  expect(start.body).toEqual({ p_user_id: userId, p_email: "robin@example.com",
    p_code_hash: createHash("sha256").update(`${userId}:${code}`).digest("hex") });

  expect((await post(sendEmailCode, "/api/account/email", { email: "robin@example.com", locale: "en" })).status).toBe(200);
  expect(sent[1].subject).toBe("Confirm your email for OpenJury");
  expect(sent[1].text).toMatch(/^Your OpenJury confirmation code is \d{6}\.\n/);

  for (const [error, status] of [["P0001", 409], ["42501", 403], ["22023", 400]] as const) {
    startError = error;
    expect((await post(sendEmailCode, "/api/account/email", { email: "robin@example.com" })).status).toBe(status);
  }

  calls = [];
  expect((await post(confirmEmailCode, "/api/account/email", { code: "12" }, "PUT")).status).toBe(400);
  expect(calls).toEqual([]);
  confirmResult = { status: "wrong" };
  expect((await post(confirmEmailCode, "/api/account/email", { code: "123456" }, "PUT")).status).toBe(400);
  confirmResult = { status: "expired" };
  expect((await post(confirmEmailCode, "/api/account/email", { code: "123456" }, "PUT")).status).toBe(410);
  expect(calls.some((call) => call.method === "PUT")).toBe(false);
  confirmResult = { status: "ok", email: "robin@example.com" };
  const confirmed = await post(confirmEmailCode, "/api/account/email", { code }, "PUT");
  expect(confirmed.status).toBe(200);
  expect(calls.find((call) => call.method === "PUT")).toMatchObject({
    path: `/auth/v1/admin/users/${userId}`, body: { email: "robin@example.com", email_confirm: true },
    auth: ["Bearer", env.SUPABASE_SERVICE_ROLE_KEY].join(" "),
  });
});

test("a required password change saves the password and clears the flag together", async () => {
  expect((await post(requiredPasswordChange, "/api/account/password/required", { password: "brand new pw" }, "POST", "")).status).toBe(401);
  expect((await post(requiredPasswordChange, "/api/account/password/required", { password: "short" })).status).toBe(400);
  mustChange = false;
  expect((await post(requiredPasswordChange, "/api/account/password/required", { password: "brand new pw" })).status).toBe(409);
  expect(calls.some((call) => call.method === "PUT")).toBe(false);
  mustChange = true;
  expect((await post(requiredPasswordChange, "/api/account/password/required", { password: "brand new pw" })).status).toBe(200);
  expect(calls.find((call) => call.method === "PUT")).toMatchObject({
    body: { password: "brand new pw", app_metadata: { must_change_password: false } },
    auth: ["Bearer", env.SUPABASE_SERVICE_ROLE_KEY].join(" "),
  });
});
