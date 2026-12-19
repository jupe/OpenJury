import { passwordProblem } from "@/lib/usernames";
import { backendConfiguration, bearer, boundedBody, json, pushClient, uuidPattern } from "@/lib/web-push";

export const runtime = "nodejs";

// Username accounts may have no email to recover a password with, so a
// platform admin sets a temporary one and passes it on; the owner must replace
// it when they next sign in. Email accounts recover by email.
export async function POST(request: Request) {
  const token = bearer(request);
  if (!token) return json({ error: "Authentication required" }, 401);
  let userId: string, password: string;
  try {
    const body = await boundedBody(request) as { userId?: unknown; password?: unknown } | null;
    if (!body || typeof body.userId !== "string" || !uuidPattern.test(body.userId)
      || typeof body.password !== "string") return json({ error: "Invalid request" }, 400);
    userId = body.userId;
    password = body.password;
  } catch {
    return json({ error: "Invalid request" }, 400);
  }
  const weakness = passwordProblem(password);
  if (weakness) return json({ error: weakness }, 400);
  const config = backendConfiguration(true);
  if (!config) return json({ error: "Password reset is not configured" }, 503);
  try {
    const client = pushClient(config.url, config.anonKey, token);
    const { data: caller, error: authError } = await client.auth.getUser(token);
    if (authError || !caller.user) return json({ error: "Authentication required" }, 401);
    const { data: isAdmin, error: adminError } = await client.rpc("is_platform_admin");
    if (adminError || isAdmin !== true) return json({ error: "Platform administrator access required" }, 403);
    const admin = pushClient(config.url, config.serviceKey!);
    const { data: username, error: usernameError } = await admin.rpc("get_account_username", { p_user_id: userId });
    if (usernameError) throw new Error("Lookup failed");
    if (typeof username !== "string" || !username) {
      return json({ error: "Only username accounts get a password from an admin. Others reset it by email." }, 409);
    }
    // The admin knows this password, so the owner must replace it at their next sign-in.
    const { error: updateError } = await admin.auth.admin.updateUserById(userId, {
      password, app_metadata: { must_change_password: true },
    });
    if (updateError) return json({ error: "Unable to set the password. Please try again." }, 502);
    return json({ updated: true });
  } catch {
    return json({ error: "Unable to set the password. Please try again." }, 502);
  }
}
