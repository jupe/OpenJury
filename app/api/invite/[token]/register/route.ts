import {
  DISPLAY_NAME_MAX_LENGTH, isValidUsername, normalizeUsername, passwordProblem, usernameEmail,
} from "@/lib/usernames";
import { clientAddress, rateLimited } from "@/lib/rate-limit";
import { backendConfiguration, boundedBody, json, pushClient } from "@/lib/web-push";

export const runtime = "nodejs";

const INVITE_TOKEN = /^[0-9a-f]{64}$/;
const WINDOW_MS = 15 * 60_000;
// Generous enough for a whole group signing up together on one venue's Wi-Fi.
const MAX_ATTEMPTS_PER_ADDRESS = 30;
const MAX_ATTEMPTS_PER_INVITE = 200;

// One JSON line per event. Never log passwords, tokens, or usernames.
function log(event: string, details: Record<string, unknown> = {}, level: "info" | "error" = "info") {
  console[level](JSON.stringify({ scope: "invite-registration", event, ...details }));
}

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  if (!INVITE_TOKEN.test(token)) return json({ error: "This invite link is invalid or has expired." }, 404);
  let username: string, password: string, displayName: string;
  try {
    const body = await boundedBody(request) as Record<string, unknown> | null;
    username = typeof body?.username === "string" ? normalizeUsername(body.username) : "";
    password = typeof body?.password === "string" ? body.password : "";
    displayName = typeof body?.displayName === "string" ? body.displayName.trim().replace(/\s+/g, " ") : "";
  } catch {
    return json({ error: "Fill in your name, username, and password." }, 400);
  }
  if (!displayName || displayName.length > DISPLAY_NAME_MAX_LENGTH || /[\u0000-\u001f<>]/.test(displayName)) {
    return json({ error: "Enter your name, at most 80 characters." }, 400);
  }
  if (!isValidUsername(username)) {
    return json({ error: "Usernames have 3–30 lowercase letters, digits, dots, hyphens, or underscores, and start and end with a letter or digit." }, 400);
  }
  const weakness = passwordProblem(password);
  if (weakness) return json({ error: weakness }, 400);

  const config = backendConfiguration(true);
  const requestId = crypto.randomUUID();
  if (!config) {
    log("not-configured", { requestId }, "error");
    return json({ error: "Creating accounts from invite links is not available." }, 503);
  }
  if (rateLimited(`register:address:${clientAddress(request)}`, MAX_ATTEMPTS_PER_ADDRESS, WINDOW_MS)
    || rateLimited(`register:invite:${token}`, MAX_ATTEMPTS_PER_INVITE, WINDOW_MS)) {
    log("rate-limited", { requestId });
    return json({ error: "Too many attempts. Please wait a few minutes and try again." }, 429);
  }

  const admin = pushClient(config.url, config.serviceKey!);
  let createdId: string | undefined;
  try {
    const { data: preview, error: previewError } = await admin.rpc("get_invite_preview", { p_token: token });
    if (previewError) throw new Error(`Invite lookup failed: ${previewError.code ?? ""}`);
    if (!Array.isArray(preview) || !preview.length) {
      log("invite-unavailable", { requestId });
      return json({ error: "This invite link is invalid or has expired." }, 404);
    }

    const { data: created, error: createError } = await admin.auth.admin.createUser({
      email: usernameEmail(username), password, email_confirm: true,
      user_metadata: { display_name: displayName, username },
    });
    if (createError || !created.user) {
      const taken = createError && (createError.code === "email_exists" || createError.status === 422);
      log(taken ? "username-taken" : "create-failed", { requestId, status: createError?.status, code: createError?.code },
        taken ? "info" : "error");
      return taken ? json({ error: "This username is already taken." }, 409)
        : json({ error: "Unable to create your account. Please try again." }, 502);
    }
    createdId = created.user.id;

    const { data: joined, error: joinError } = await admin.rpc("register_invited_account", {
      p_token: token, p_user_id: createdId, p_username: username,
    });
    if (joinError) {
      await admin.auth.admin.deleteUser(createdId).catch(() => undefined);
      log("join-failed", { requestId, code: joinError.code }, "error");
      if (joinError.code === "P0001") return json({ error: "This username is already taken." }, 409);
      if (joinError.code === "22023") return json({ error: "This invite link is invalid or has expired." }, 404);
      return json({ error: "Unable to create your account. Please try again." }, 502);
    }
    const row = (Array.isArray(joined) ? joined[0] : joined) as { group_id?: unknown; status?: unknown } | undefined;
    if (typeof row?.group_id !== "string") throw new Error("Invalid registration response");
    // Links that need approval leave the new account waiting for a group admin.
    const pending = row.status === "pending";
    log("registered", { requestId, pending });
    return json({ registered: true, groupId: row.group_id, pending });
  } catch (error) {
    if (createdId) await admin.auth.admin.deleteUser(createdId).catch(() => undefined);
    log("unexpected-error", { requestId, error: String(error).replaceAll(token, "<invite-token>") }, "error");
    return json({ error: "Unable to create your account. Please try again." }, 502);
  }
}
