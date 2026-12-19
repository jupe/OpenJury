import type { Session } from "@supabase/supabase-js";
import { usernameFromEmail } from "@/lib/usernames";

// Remembers on this device how someone last signed in, so the sign-in screen
// can open that method next time. Holds no secrets: only the method and, for
// username accounts, the username.
const KEY = "openjury:last-sign-in";

export type LastSignIn = { method: "username"; username: string } | { method: "email" } | { method: "provider"; provider: string };

export function readLastSignIn(): LastSignIn | null {
  try {
    const value = JSON.parse(window.localStorage.getItem(KEY) || "null");
    if (value?.method === "username" && typeof value.username === "string") return { method: "username", username: value.username };
    if (value?.method === "email") return { method: "email" };
    if (value?.method === "provider" && typeof value.provider === "string") return { method: "provider", provider: value.provider };
  } catch {
    // Unavailable or malformed storage: nothing to remember.
  }
  return null;
}

/** Records how the given session signed in. */
export function rememberSignIn(session: Session) {
  // Username accounts keep their username in metadata, also after adding an email.
  const stored = session.user.user_metadata?.username;
  const username = usernameFromEmail(session.user.email) || (typeof stored === "string" && stored ? stored : null);
  const provider = typeof session.user.app_metadata?.provider === "string" ? session.user.app_metadata.provider : "email";
  const value: LastSignIn = username ? { method: "username", username }
    : provider !== "email" ? { method: "provider", provider } : { method: "email" };
  try {
    window.localStorage.setItem(KEY, JSON.stringify(value));
  } catch {
    // Without storage the sign-in screen simply shows its defaults.
  }
}
