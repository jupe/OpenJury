"use client";

import { useState, type FormEvent } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import Button from "@/components/Button";
import Card from "@/components/Card";
import { useLocale } from "@/lib/i18n";
import { passwordProblem } from "@/lib/usernames";

/** Shown instead of the app after a platform admin set this account's password. */
export default function RequiredPasswordChange({ client }: { client: SupabaseClient }) {
  const { t } = useLocale();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    const problem = passwordProblem(password) || (password !== confirmation ? "The passwords do not match." : null);
    if (problem) {
      setError(t(problem));
      return;
    }
    setSaving(true);
    setError("");
    try {
      const { data, error: sessionError } = await client.auth.getSession();
      if (sessionError || !data.session?.access_token) throw new Error("Authentication required");
      const response = await fetch("/api/account/password/required", {
        method: "POST",
        headers: { Authorization: ["Bearer", data.session.access_token].join(" "), "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.updated) throw new Error(result.error || "Unable to change your password. Please try again.");
      // A fresh token carries the cleared flag, which lets the app through.
      const { error: refreshError } = await client.auth.refreshSession();
      if (refreshError) throw new Error("Your password was changed. Sign in again with the new password.");
    } catch (failure) {
      setError(t(failure instanceof Error ? failure.message : "Unable to change your password. Please try again."));
      setSaving(false);
    }
  }

  return (
    <Card title={t("Choose a new password")}>
      <p>{t("A platform admin set a temporary password for your account. Choose your own password to continue.")}</p>
      <form onSubmit={save} className="space-y-4" aria-busy={saving} noValidate>
        <label className="block">{t("New password")}
          <input type="password" autoComplete="new-password" required minLength={8} value={password} disabled={saving}
            onChange={(event) => setPassword(event.target.value)}
            className="mt-1 block min-h-12 w-full rounded border border-slate-300 p-2" />
        </label>
        <label className="block">{t("Repeat new password")}
          <input type="password" autoComplete="new-password" required value={confirmation} disabled={saving}
            onChange={(event) => setConfirmation(event.target.value)}
            className="mt-1 block min-h-12 w-full rounded border border-slate-300 p-2" />
        </label>
        {error && <p role="alert">{error}</p>}
        <Button type="submit" disabled={saving}>{t(saving ? "Saving…" : "Save new password")}</Button>
      </form>
    </Card>
  );
}
