import { createHash, randomInt } from "node:crypto";
import { emailConfirmationEmail, emailLocale, type EmailLocale } from "@/lib/email-text";
import { describeMailError, mailConfiguration, mailer, sendMail } from "@/lib/mailer";
import { rateLimited } from "@/lib/rate-limit";
import { backendConfiguration, bearer, boundedBody, json, pushClient } from "@/lib/web-push";

export const runtime = "nodejs";

// Username accounts add an email with a code the app sends itself: Supabase's
// secure email change would also confirm at the reserved address, which
// receives no mail. Once confirmed, the server sets the address as verified.

function codeHash(userId: string, code: string) {
  return createHash("sha256").update(`${userId}:${code}`).digest("hex");
}

function log(event: string, details: Record<string, unknown> = {}, level: "info" | "error" = "info") {
  console[level](JSON.stringify({ scope: "account-email", event, ...details }));
}

async function caller(request: Request) {
  const token = bearer(request);
  const config = backendConfiguration(true);
  if (!token) return { response: json({ error: "Authentication required" }, 401) };
  if (!config) return { response: json({ error: "Adding an email is not configured" }, 503) };
  const { data, error } = await pushClient(config.url, config.anonKey, token).auth.getUser(token);
  if (error || !data.user) return { response: json({ error: "Authentication required" }, 401) };
  return { user: data.user, admin: pushClient(config.url, config.serviceKey!) };
}

/** Sends a six-digit code to the new address. */
export async function POST(request: Request) {
  let email: string;
  let locale: EmailLocale;
  try {
    const body = await boundedBody(request) as { email?: unknown; locale?: unknown } | null;
    email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    // The app's current language; Finnish by default.
    locale = emailLocale(body?.locale);
  } catch {
    return json({ error: "Enter a valid email address" }, 400);
  }
  if (!email || email.length > 320 || !/^[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+$/.test(email)) {
    return json({ error: "Enter a valid email address" }, 400);
  }
  const mail = mailConfiguration();
  if ("error" in mail) {
    log("not-configured", { reason: mail.error }, "error");
    return json({ error: "Adding an email is not configured" }, 503);
  }
  try {
    const auth = await caller(request);
    if (!auth.user) return auth.response;
    if (rateLimited(`account-email:${auth.user.id}`, 5, 15 * 60_000)) {
      return json({ error: "Too many attempts. Please wait a few minutes and try again." }, 429);
    }
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const { error } = await auth.admin.rpc("start_account_email_verification", {
      p_user_id: auth.user.id, p_email: email, p_code_hash: codeHash(auth.user.id, code),
    });
    if (error) {
      if (error.code === "P0001") return json({ error: "This email address is already used by another account." }, 409);
      if (error.code === "42501") return json({ error: "Only username accounts add an email here." }, 403);
      if (error.code === "22023") return json({ error: "Enter a valid email address" }, 400);
      throw new Error(`Verification failed: ${error.code ?? ""}`);
    }
    const transport = mailer.createTransport(mail);
    try {
      await sendMail(transport, mail, {
        from: mail.from,
        to: [email],
        ...emailConfirmationEmail(locale, code),
      });
    } catch (failure) {
      log("smtp-rejected", describeMailError(failure, email), "error");
      return json({ error: "Unable to send the code. Please try again." }, 502);
    } finally {
      transport.close();
    }
    log("code-sent", { recipientDomain: email.split("@")[1] });
    return json({ sent: true });
  } catch (failure) {
    log("unexpected-error", { error: String(failure) }, "error");
    return json({ error: "Unable to send the code. Please try again." }, 502);
  }
}

/** Confirms the code and makes the address the account's verified email. */
export async function PUT(request: Request) {
  let code: string;
  try {
    const body = await boundedBody(request) as { code?: unknown } | null;
    code = typeof body?.code === "string" ? body.code.trim() : "";
  } catch {
    return json({ error: "The code is not correct." }, 400);
  }
  if (!/^\d{6}$/.test(code)) return json({ error: "The code is not correct." }, 400);
  try {
    const auth = await caller(request);
    if (!auth.user) return auth.response;
    const { data, error } = await auth.admin.rpc("confirm_account_email_verification", {
      p_user_id: auth.user.id, p_code_hash: codeHash(auth.user.id, code),
    });
    if (error) throw new Error(`Confirmation failed: ${error.code ?? ""}`);
    const result = data as { status?: string; email?: string } | null;
    if (result?.status === "wrong") return json({ error: "The code is not correct." }, 400);
    if (result?.status !== "ok" || typeof result.email !== "string") {
      return json({ error: "The code has expired. Request a new one." }, 410);
    }
    const { error: updateError } = await auth.admin.auth.admin.updateUserById(auth.user.id, {
      email: result.email, email_confirm: true,
    });
    if (updateError) {
      const taken = updateError.code === "email_exists" || updateError.status === 422;
      return json({ error: taken ? "This email address is already used by another account."
        : "Unable to add the email. Please try again." }, taken ? 409 : 502);
    }
    log("email-added", { recipientDomain: result.email.split("@")[1] });
    return json({ updated: true, email: result.email });
  } catch (failure) {
    log("unexpected-error", { error: String(failure) }, "error");
    return json({ error: "Unable to add the email. Please try again." }, 502);
  }
}
