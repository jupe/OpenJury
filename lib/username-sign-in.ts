import type { SupabaseClient } from "@supabase/supabase-js";
import { normalizeUsername, usernameEmail } from "@/lib/usernames";

/**
 * Signs in a username account. The server resolves the username to the
 * account's current email, which may be a real address added later, and
 * returns a session. Without server configuration (local development) the
 * reserved address is tried directly. Resolves to an error message, or null.
 */
export async function signInWithUsername(client: SupabaseClient, username: string, password: string): Promise<string | null> {
  const name = normalizeUsername(username);
  const response = await fetch("/api/auth/username-sign-in", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: name, password }),
  });
  if (response.status === 503) {
    const { error } = await client.auth.signInWithPassword({ email: usernameEmail(name), password });
    return error ? error.message : null;
  }
  const result = await response.json().catch(() => ({})) as { access_token?: string; refresh_token?: string; error?: string };
  if (!response.ok || !result.access_token || !result.refresh_token) return result.error || "Invalid login credentials";
  const { error } = await client.auth.setSession({ access_token: result.access_token, refresh_token: result.refresh_token });
  return error ? error.message : null;
}
