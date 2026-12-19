import { clientAddress, rateLimited } from "@/lib/rate-limit";
import { isValidUsername, normalizeUsername } from "@/lib/usernames";
import { backendConfiguration, boundedBody, json, pushClient } from "@/lib/web-push";

export const runtime = "nodejs";

const WINDOW_MS = 15 * 60_000;
const invalid = () => json({ error: "Invalid login credentials" }, 400);

// Signs in on the server so the account's current email, which may be a real
// address added later, is never revealed for a username. Every failure looks
// the same as a wrong password.
export async function POST(request: Request) {
  let username: string, password: string;
  try {
    const body = await boundedBody(request) as { username?: unknown; password?: unknown } | null;
    username = typeof body?.username === "string" ? normalizeUsername(body.username) : "";
    password = typeof body?.password === "string" ? body.password : "";
  } catch {
    return invalid();
  }
  if (!isValidUsername(username) || !password || password.length > 256) return invalid();
  const config = backendConfiguration(true);
  if (!config) return json({ error: "Username sign-in is not configured" }, 503);
  if (rateLimited(`sign-in:address:${clientAddress(request)}`, 30, WINDOW_MS)
    || rateLimited(`sign-in:username:${username}`, 10, WINDOW_MS)) {
    return json({ error: "Too many attempts. Please wait a few minutes and try again." }, 429);
  }
  try {
    const admin = pushClient(config.url, config.serviceKey!);
    const { data: email, error: lookupError } = await admin.rpc("get_username_sign_in_email", { p_username: username });
    if (lookupError) throw new Error("Lookup failed");
    if (typeof email !== "string" || !email) return invalid();
    const { data, error } = await pushClient(config.url, config.anonKey).auth.signInWithPassword({ email, password });
    if (error || !data.session) return invalid();
    return json({ access_token: data.session.access_token, refresh_token: data.session.refresh_token });
  } catch {
    return json({ error: "Unable to sign in. Please try again." }, 502);
  }
}
