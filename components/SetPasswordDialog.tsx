"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useAuth } from "@/components/AuthBoundary";
import Button from "@/components/Button";
import { useLocale } from "@/lib/i18n";
import { accountLabel, passwordProblem } from "@/lib/usernames";

/** Lets a platform admin give a username account a new password to pass on. */
export default function SetPasswordDialog({ account, onClose }: {
  account: { id: string; email: string | null; display_name: string | null };
  onClose: () => void;
}) {
  const { client } = useAuth();
  const { t } = useLocale();
  const titleId = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState(false);

  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    const problem = passwordProblem(password);
    if (problem) {
      setError(t(problem));
      return;
    }
    setPending(true);
    setError("");
    try {
      const { data, error: sessionError } = await client.auth.getSession();
      if (sessionError || !data.session?.access_token) throw new Error("Authentication required");
      const response = await fetch("/api/account/password", {
        method: "POST",
        headers: { Authorization: ["Bearer", data.session.access_token].join(" "), "Content-Type": "application/json" },
        body: JSON.stringify({ userId: account.id, password }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok || !result.updated) throw new Error(result.error || "Unable to set the password. Please try again.");
      setDone(true);
    } catch (failure) {
      setError(t(failure instanceof Error ? failure.message : "Unable to set the password. Please try again."));
    } finally {
      setPending(false);
    }
  }

  return (
    <dialog ref={dialog} aria-labelledby={titleId}
      onCancel={(event) => { event.preventDefault(); if (!pending) onClose(); }}
      className="app-dialog m-auto w-[min(32rem,calc(100vw-2rem))] rounded-2xl p-5 shadow-xl">
      <form className="space-y-4" aria-busy={pending} onSubmit={(event) => void save(event)}>
        <h2 id={titleId} className="text-lg font-semibold">{t("Set a new password")}</h2>
        <div className="break-words">
          {account.display_name && <p className="font-semibold">{account.display_name}</p>}
          <p>{accountLabel(account.email)}</p>
        </div>
        {done ? <p role="status">{t("Password set. Give it to them privately. They must choose a new password when they sign in.")}</p> : (
          <label className="block">{t("New password")}
            <input type="text" autoComplete="off" spellCheck={false} required minLength={8} value={password} disabled={pending}
              onChange={(event) => setPassword(event.target.value)}
              className="mt-1 block min-h-12 w-full rounded border border-slate-300 p-2 font-mono" />
          </label>
        )}
        {error && <p role="alert">{error}</p>}
        <div className="flex flex-wrap items-center justify-end gap-3">
          <Button type="button" variant="secondary" disabled={pending} onClick={onClose}>{t(done ? "Close" : "Cancel")}</Button>
          {!done && <Button type="submit" disabled={pending}>{t(pending ? "Saving…" : "Set password")}</Button>}
        </div>
      </form>
    </dialog>
  );
}
