"use client";

import { useEffect, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { SupabaseClient } from "@supabase/supabase-js";
import AuthBoundary from "@/components/AuthBoundary";
import Button from "@/components/Button";
import Card from "@/components/Card";
import { offerInstallTip } from "@/components/InstallTip";
import { InviteAcceptance, RememberInvite, forgetPendingInvite } from "@/components/Membership";
import { useContextLocale, useLocale } from "@/lib/i18n";
import { signInWithUsername } from "@/lib/username-sign-in";
import {
  DISPLAY_NAME_MAX_LENGTH, isValidUsername, normalizeUsername, passwordProblem,
} from "@/lib/usernames";

const INVITE_TOKEN = /^[0-9a-f]{64}$/;

/** The invite page: join while signed in, or create a username account from the link. */
export function InvitePageContent({ token }: { token: string }) {
  return (
    <>
      {/* Remembered before sign-in, which returns to the dashboard. */}
      <RememberInvite token={token} />
      <AuthBoundary signedOutInApp signedOut={({ client, demo }) => <InviteRegistration token={token} client={client} demo={demo} />}>
        <InviteAcceptance token={token} />
      </AuthBoundary>
    </>
  );
}

type Preview = { group_name: string; expires_at: string; requires_approval?: boolean; default_locale?: string };

function InviteRegistration({ token, client, demo }: { token: string; client: SupabaseClient; demo: boolean }) {
  const { t, formatDateTime } = useLocale();
  const router = useRouter();
  const [preview, setPreview] = useState<Preview | null | undefined>(undefined);
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  // Visitors without their own language choice see the group's.
  useContextLocale(preview?.default_locale);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        if (!INVITE_TOKEN.test(token)) throw new Error("Invalid invite");
        const { data, error: previewError } = await client.rpc("get_invite_preview", { p_token: token });
        if (!active) return;
        if (previewError) throw previewError;
        setPreview(((data || []) as Preview[])[0] ?? null);
      } catch {
        if (active) setPreview(null);
      }
    })();
    return () => { active = false; };
  }, [client, token]);

  function problem() {
    if (!displayName.trim()) return "Enter your name, at most 80 characters.";
    if (!isValidUsername(normalizeUsername(username))) {
      return "Usernames have 3–30 lowercase letters, digits, dots, hyphens, or underscores, and start and end with a letter or digit.";
    }
    return passwordProblem(password) || (password !== confirmation ? "The passwords do not match." : null);
  }

  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || demo) return;
    const invalid = problem();
    if (invalid) {
      setError(t(invalid));
      return;
    }
    setPending(true);
    setError("");
    const name = normalizeUsername(username);
    try {
      const response = await fetch(`/api/invite/${encodeURIComponent(token)}/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: name, password, displayName: displayName.trim() }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.registered) throw new Error(result.error || "Unable to create your account. Please try again.");
      const signInError = await signInWithUsername(client, name, password);
      if (signInError) throw new Error("Your account was created. Sign in with your username and password.");
      // Waiting for approval: this page now shows the request's state once signed in.
      if (result.pending) return;
      // Already a member: go straight to the group instead of back to this invite.
      forgetPendingInvite();
      offerInstallTip(name);
      router.replace(`/group/${encodeURIComponent(String(result.groupId))}`);
    } catch (failure) {
      setError(t(failure instanceof Error ? failure.message : "Unable to create your account. Please try again."));
      setPending(false);
    }
  }

  if (preview === undefined) return <p role="status">{t("Opening invite…")}</p>;
  if (preview === null) {
    return (
      <Card title={t("Invite unavailable")}>
        <p>{t("This invite link is invalid or has expired. Ask a group admin for a new one.")}</p>
      </Card>
    );
  }
  return (
    <Card title={t("Join {group}", { group: preview.group_name })}>
      <p>{t("New to OpenJury? Create an account to join. No email is needed.")}</p>
      <p className="text-sm text-slate-600">{t("This invite link works until {date}.", { date: formatDateTime(preview.expires_at) })}</p>
      {preview.requires_approval && <p className="text-sm text-slate-600">{t("A group admin approves new members before they join.")}</p>}
      {demo ? <p>{t("Creating accounts is unavailable in the demo. Pick a demo person in the toolbar below.")}</p> : (
        <form onSubmit={register} className="space-y-4" aria-busy={pending} noValidate>
          <label className="block">{t("Your name")}
            <input type="text" autoComplete="name" required maxLength={DISPLAY_NAME_MAX_LENGTH} disabled={pending} value={displayName}
              onChange={(event) => setDisplayName(event.target.value)} aria-describedby="register-name-hint"
              className="mt-1 block min-h-12 w-full rounded border border-slate-300 p-2" />
          </label>
          <p id="register-name-hint" className="-mt-3 text-xs text-slate-500">{t("Shown to the group, for example in results.")}</p>
          <label className="block">{t("Username")}
            <input type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} required maxLength={30} disabled={pending}
              value={username} onChange={(event) => setUsername(event.target.value)} aria-describedby="register-username-hint"
              className="mt-1 block min-h-12 w-full rounded border border-slate-300 p-2" />
          </label>
          <p id="register-username-hint" className="-mt-3 text-xs text-slate-500">{t("You sign in with this. 3–30 lowercase letters, digits, dots, hyphens, or underscores.")}</p>
          <label className="block">{t("Password")}
            <input type="password" autoComplete="new-password" required minLength={8} disabled={pending} value={password}
              onChange={(event) => setPassword(event.target.value)} aria-describedby="register-password-hint"
              className="mt-1 block min-h-12 w-full rounded border border-slate-300 p-2" />
          </label>
          <p id="register-password-hint" className="-mt-3 text-xs text-slate-500">{t("At least 8 characters.")}</p>
          <label className="block">{t("Repeat password")}
            <input type="password" autoComplete="new-password" required disabled={pending} value={confirmation}
              onChange={(event) => setConfirmation(event.target.value)}
              className="mt-1 block min-h-12 w-full rounded border border-slate-300 p-2" />
          </label>
          {error && <p role="alert">{error}</p>}
          <Button type="submit" disabled={pending}>{t(pending ? "Creating account…" : "Create account and join")}</Button>
        </form>
      )}
      <p className="border-t border-slate-100 pt-4 text-sm">{t("Already have an account? Sign in below and you can join right after.")}</p>
    </Card>
  );
}
