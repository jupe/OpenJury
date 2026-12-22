"use client";

import { useState, type FormEvent } from "react";
import { useAuth } from "@/components/AuthBoundary";
import Breadcrumbs from "@/components/Breadcrumbs";
import Card from "@/components/Card";
import IconButton from "@/components/IconButton";
import PushNotifications from "@/components/PushNotifications";
import { InstallLink } from "@/components/InstallOffer";
import Button from "@/components/Button";
import DeleteAccountDialog, { demoDeletionMessage } from "@/components/DeleteAccountDialog";
import { failureMessage } from "@/lib/errors";
import { useLocale } from "@/lib/i18n";
import { getEnabledSocialProviders, type SocialProvider } from "@/lib/supabase";
import { passwordProblem, usernameFromEmail } from "@/lib/usernames";

/** The signed-in user's own profile: their email and optional display name. */
export function ProfileSettings() {
  const { t } = useLocale();
  const { client, session, demo } = useAuth();
  const initialName = typeof session.user.user_metadata.display_name === "string" ? session.user.user_metadata.display_name.trim() : "";
  const [savedName, setSavedName] = useState(initialName);
  const [name, setName] = useState(initialName);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const [linking, setLinking] = useState(false);
  const [linkError, setLinkError] = useState("");
  const [deleting, setDeleting] = useState(false);
  const providers = demo ? [] : getEnabledSocialProviders();
  // Set when the account was created from an invite link; kept after an email is added.
  const metadataUsername = typeof session.user.user_metadata.username === "string" ? session.user.user_metadata.username : "";
  const username = usernameFromEmail(session.user.email) || metadataUsername;
  const hasRealEmail = !!session.user.email && !usernameFromEmail(session.user.email);

  async function linkProvider(provider: SocialProvider) {
    if (linking || !providers.some(({ id }) => id === provider.id)) return;
    setLinking(true);
    setLinkError("");
    try {
      const { error } = await client.auth.linkIdentity({
        provider: provider.id,
        options: { redirectTo: `${window.location.origin}/profile` },
      });
      if (error) throw error;
    } catch (failure) {
      setLinkError(t("Unable to link {provider}: {error}", { provider: provider.name, error: t(failureMessage(failure)) }));
      setLinking(false);
    }
  }

  function startEditing() {
    setName(savedName);
    setError("");
    setSaved(false);
    setEditing(true);
  }

  function cancelEditing() {
    setName(savedName);
    setError("");
    setEditing(false);
  }

  async function saveName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError("");
    setSaved(false);
    try {
      const { error: updateError } = await client.auth.updateUser({
        data: { display_name: name.trim() || null },
      });
      if (updateError) throw updateError;
      const updatedName = name.trim();
      setName(updatedName);
      setSavedName(updatedName);
      setSaved(true);
      setEditing(false);
    } catch (failure) {
      setError(t("Unable to save your name: {error}", { error: t(failureMessage(failure)) }));
    } finally {
      setSaving(false);
    }
  }

  return (
    <>
      <Breadcrumbs items={[{ label: t("Home"), href: "/" }, { label: t("Profile") }]} />
      <Card title={t("Account details")}>
        <dl>
          {username && <>
            <dt className="text-sm font-semibold text-slate-900">{t("Username")}</dt>
            <dd className="mb-3 break-all">{username}</dd>
          </>}
          <dt className="text-sm font-semibold text-slate-900">{t("Email address")}</dt>
          <dd className="break-all">{hasRealEmail ? session.user.email : username ? t("Not added") : session.user.id}</dd>
        </dl>
        {username && !hasRealEmail && !demo && <AddEmail />}
        <div className="mt-4 border-t border-slate-100 pt-4">
          {editing ? (
            <form onSubmit={saveName} onKeyDown={(event) => { if (event.key === "Escape" && !saving) cancelEditing(); }} aria-busy={saving}>
              <label htmlFor="profile-name" className="block text-sm font-semibold text-slate-900">{t("Your name")}</label>
              <div className="mt-1 flex gap-2">
                <input id="profile-name" autoComplete="nickname" maxLength={100} value={name} disabled={saving}
                  aria-describedby="profile-name-hint"
                  onChange={(event) => { setName(event.target.value); setSaved(false); }}
                  className="block min-h-12 min-w-0 flex-1 rounded border border-slate-300 p-2" />
                <IconButton type="submit" icon={saving ? "pending" : "save"} tone="primary"
                  aria-label={t(saving ? "Saving…" : "Save name")} disabled={saving} />
                <IconButton icon="cancel" aria-label={t("Cancel edit")} disabled={saving} onClick={cancelEditing} />
              </div>
            </form>
          ) : (
            <div className="flex items-center gap-2">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-semibold text-slate-900">{t("Your name")}</p>
                <p className="break-words">{savedName || "—"}</p>
              </div>
              <IconButton icon="edit" aria-label={t("Edit name")} onClick={startEditing} />
            </div>
          )}
          <p id="profile-name-hint" className="mt-1 text-xs text-slate-500">{t("Optional. Shown in lists and published results. Only you can change it.")}</p>
          {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
          {saved && <p role="status" className="mt-2 text-sm">{t("Your name has been saved.")}</p>}
        </div>
      </Card>
      {username && !demo && <ChangePassword />}
      <PushNotifications />
      <InstallLink />
      <Card title={t("Delete your account")} action={<IconButton icon="remove" tone="danger" aria-label={t("Delete your account")} onClick={() => setDeleting(true)} />}>
        <p>{t("Permanently delete your account and its personal data.")}</p>
        {demo && <p>{t(demoDeletionMessage)}</p>}
      </Card>
      {deleting && <DeleteAccountDialog account={{ id: session.user.id, email: session.user.email, display_name: savedName }}
        onCancel={() => setDeleting(false)} />}
      {providers.length > 0 && (
        <Card title={t("Linked sign-in services")}>
          <p>{t("Link another service while signed in to keep your groups, entries, and votes in this account, even if its email is different.")}</p>
          <ul className="space-y-3">
            {providers.map((provider) => {
              const linked = session.user.identities?.some((identity) => identity.provider === provider.id) === true;
              return <li key={provider.id} className="flex flex-wrap items-center justify-between gap-2">
                <span>{provider.name}</span>
                {linked ? <span>{t("Linked")}</span> : (
                  <Button disabled={linking} onClick={() => linkProvider(provider)}>
                    {t("Link {provider}", { provider: provider.name })}
                  </Button>
                )}
              </li>;
            })}
          </ul>
          {linking && <p role="status">{t("Redirecting to sign-in…")}</p>}
          {linkError && <p role="alert">{linkError}</p>}
        </Card>
      )}
    </>
  );
}

/** Username accounts have no email sign-in, so they keep their password here. */
function ChangePassword() {
  const { t } = useLocale();
  const { client } = useAuth();
  const [password, setPassword] = useState("");
  const [confirmation, setConfirmation] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving) return;
    setSaved(false);
    const problem = passwordProblem(password) || (password !== confirmation ? "The passwords do not match." : null);
    if (problem) {
      setError(t(problem));
      return;
    }
    setSaving(true);
    setError("");
    try {
      const { error: updateError } = await client.auth.updateUser({ password });
      if (updateError) throw updateError;
      setPassword("");
      setConfirmation("");
      setSaved(true);
    } catch (failure) {
      setError(t("Unable to change your password: {error}", { error: t(failureMessage(failure)) }));
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card title={t("Change password")}>
      <form onSubmit={save} className="space-y-4" aria-busy={saving}>
        <label className="block">{t("New password")}
          <input type="password" autoComplete="new-password" required minLength={8} value={password} disabled={saving}
            onChange={(event) => { setPassword(event.target.value); setSaved(false); }}
            className="mt-1 block min-h-12 w-full rounded border border-slate-300 p-2" />
        </label>
        <label className="block">{t("Repeat new password")}
          <input type="password" autoComplete="new-password" required value={confirmation} disabled={saving}
            onChange={(event) => { setConfirmation(event.target.value); setSaved(false); }}
            className="mt-1 block min-h-12 w-full rounded border border-slate-300 p-2" />
        </label>
        <Button type="submit" disabled={saving}>{t(saving ? "Saving…" : "Change password")}</Button>
        {error && <p role="alert">{error}</p>}
        {saved && <p role="status">{t("Your password has been changed.")}</p>}
      </form>
    </Card>
  );
}

/** Username accounts may add an email, for recovery and notifications, with an emailed code. */
function AddEmail() {
  const { t, locale } = useLocale();
  const { client } = useAuth();
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [sentTo, setSentTo] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function call(method: "POST" | "PUT", body: object) {
    const { data, error: sessionError } = await client.auth.getSession();
    if (sessionError || !data.session?.access_token) throw new Error("Authentication required");
    const response = await fetch("/api/account/email", {
      method,
      headers: { Authorization: ["Bearer", data.session.access_token].join(" "), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result.error || "Unable to add the email. Please try again.");
    return result;
  }

  async function send(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !email.trim()) return;
    setPending(true);
    setError("");
    try {
      // The code email is written in the language the app shows.
      await call("POST", { email: email.trim(), locale });
      setSentTo(email.trim().toLowerCase());
      setCode("");
    } catch (failure) {
      setError(t(failure instanceof Error ? failure.message : "Unable to send the code. Please try again."));
    } finally {
      setPending(false);
    }
  }

  async function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;
    setPending(true);
    setError("");
    try {
      await call("PUT", { code: code.trim() });
      // A fresh token carries the new address.
      await client.auth.refreshSession();
    } catch (failure) {
      setError(t(failure instanceof Error ? failure.message : "Unable to add the email. Please try again."));
      setPending(false);
    }
  }

  return (
    <div className="mt-4 border-t border-slate-100 pt-4">
      <p className="text-sm font-semibold text-slate-900">{t("Add an email")}</p>
      <p className="text-sm text-slate-600">{t("Optional. Lets you get email notifications and sign in with an email link. You keep signing in with your username too.")}</p>
      {sentTo ? (
        <form onSubmit={confirm} className="mt-2 space-y-3" aria-busy={pending}>
          <p role="status">{t("We sent a code to {email}.", { email: sentTo })}</p>
          <label className="block">{t("Confirmation code")}
            <input type="text" inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} required value={code} disabled={pending}
              onChange={(event) => setCode(event.target.value)} className="mt-1 block min-h-12 w-full rounded border border-slate-300 p-2" />
          </label>
          <div className="flex flex-wrap gap-3">
            <Button type="submit" disabled={pending || code.trim().length !== 6}>{t(pending ? "Saving…" : "Confirm email")}</Button>
            <Button type="button" variant="secondary" disabled={pending} onClick={() => { setSentTo(""); setError(""); }}>{t("Use another email")}</Button>
          </div>
        </form>
      ) : (
        <form onSubmit={send} className="mt-2 space-y-3" aria-busy={pending}>
          <label className="block">{t("Email address")}
            <input type="email" autoComplete="email" autoCapitalize="none" spellCheck={false} required maxLength={320} value={email} disabled={pending}
              onChange={(event) => setEmail(event.target.value)} className="mt-1 block min-h-12 w-full rounded border border-slate-300 p-2" />
          </label>
          <Button type="submit" disabled={pending || !email.trim()}>{t(pending ? "Sending code…" : "Send code")}</Button>
        </form>
      )}
      {error && <p role="alert" className="mt-2">{error}</p>}
    </div>
  );
}
