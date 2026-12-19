// Accounts created from an invite link sign in with a username and password.
// Supabase Auth identifies accounts by email, so each username maps to an
// address on a reserved domain (RFC 2606) that can never receive mail or match
// a real address, a platform admin, or an email invitation.
// Keep in step with public.username_email_domain() in migration 37.
export const USERNAME_EMAIL_DOMAIN = "users.openjury.invalid";

/** 3–30 characters: lowercase letters, digits, and . _ - inside, never at the ends. */
export const USERNAME_PATTERN = /^[a-z0-9](?:[a-z0-9._-]{1,28})[a-z0-9]$/;
export const PASSWORD_MIN_LENGTH = 8;
// bcrypt, used by Supabase Auth, ignores bytes past 72.
export const PASSWORD_MAX_BYTES = 72;
export const DISPLAY_NAME_MAX_LENGTH = 80;

export function normalizeUsername(value: string) {
  return value.trim().toLowerCase();
}

export function isValidUsername(value: string) {
  return USERNAME_PATTERN.test(value) && !/[._-]{2}/.test(value);
}

export function passwordProblem(password: string): string | null {
  if (password.length < PASSWORD_MIN_LENGTH) return "Use at least 8 characters in your password.";
  if (new TextEncoder().encode(password).length > PASSWORD_MAX_BYTES) return "Use at most 72 characters in your password.";
  return null;
}

export function usernameEmail(username: string) {
  return `${normalizeUsername(username)}@${USERNAME_EMAIL_DOMAIN}`;
}

/** The username of a username account, or null for an ordinary email account. */
export function usernameFromEmail(email: string | null | undefined) {
  const suffix = `@${USERNAME_EMAIL_DOMAIN}`;
  const normalized = email?.trim().toLowerCase();
  return normalized?.endsWith(suffix) ? normalized.slice(0, -suffix.length) : null;
}

/** How an account's email is shown: username accounts show their username instead. */
export function accountLabel(email: string | null | undefined) {
  const username = usernameFromEmail(email);
  return username ? `@${username}` : email ?? "";
}
