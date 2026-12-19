import { passwordProblem } from "@/lib/usernames";
import { backendConfiguration, bearer, boundedBody, json, pushClient } from "@/lib/web-push";

export const runtime = "nodejs";

// After a platform admin sets a password, the owner replaces it here. The new
// password and the cleared flag are saved together with the service role, so
// the flag, which users cannot edit themselves, never outlives the change.
export async function POST(request: Request) {
  const token = bearer(request);
  if (!token) return json({ error: "Authentication required" }, 401);
  let password: string;
  try {
    const body = await boundedBody(request) as { password?: unknown } | null;
    password = typeof body?.password === "string" ? body.password : "";
  } catch {
    return json({ error: "Invalid request" }, 400);
  }
  const weakness = passwordProblem(password);
  if (weakness) return json({ error: weakness }, 400);
  const config = backendConfiguration(true);
  if (!config) return json({ error: "Password change is not configured" }, 503);
  try {
    const { data, error } = await pushClient(config.url, config.anonKey, token).auth.getUser(token);
    if (error || !data.user) return json({ error: "Authentication required" }, 401);
    if (data.user.app_metadata?.must_change_password !== true) {
      return json({ error: "No password change is required." }, 409);
    }
    const { error: updateError } = await pushClient(config.url, config.serviceKey!).auth.admin.updateUserById(data.user.id, {
      password, app_metadata: { must_change_password: false },
    });
    if (updateError) return json({ error: "Unable to change your password. Please try again." }, 502);
    return json({ updated: true });
  } catch {
    return json({ error: "Unable to change your password. Please try again." }, 502);
  }
}
