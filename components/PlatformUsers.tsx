"use client";

import { useEffect, useState } from "react";
import AddToGroupDialog from "@/components/AddToGroupDialog";
import { useAuth } from "@/components/AuthBoundary";
import Button from "@/components/Button";
import Card from "@/components/Card";
import DeleteAccountDialog, { demoDeletionMessage } from "@/components/DeleteAccountDialog";
import IconButton from "@/components/IconButton";
import { usePlatformAdminStatus } from "@/components/PlatformAdmin";
import SetPasswordDialog from "@/components/SetPasswordDialog";
import { useLocale } from "@/lib/i18n";
import { accountLabel, usernameFromEmail } from "@/lib/usernames";

type PlatformUser = {
  id: string;
  email: string | null;
  display_name: string | null;
  created_at: string;
  last_active_at: string | null;
  groups: { id: string; name: string; role: "admin" | "member" }[];
  username?: string | null;
};

const pageSize = 100;

export default function PlatformUsers() {
  const { client, demo, session } = useAuth();
  const { t, formatDateTime } = useLocale();
  const [authorized, setAuthorized] = useState(false);
  // Also false while viewing as a member; each page of users still re-checks access with the server.
  const platformAdmin = usePlatformAdminStatus() === "authorized";
  const [users, setUsers] = useState<PlatformUser[]>([]);
  const [offset, setOffset] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [selected, setSelected] = useState<PlatformUser | null>(null);
  const [adding, setAdding] = useState<PlatformUser | null>(null);
  const [resetting, setResetting] = useState<PlatformUser | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    let adminVerified = false;
    if (!platformAdmin) return () => { active = false; controller.abort(); };
    void (async () => {
      try {
        const admin = await client.rpc("is_platform_admin").abortSignal(controller.signal);
        if (!active) return;
        if (admin.error || admin.data !== true) {
          setAuthorized(false);
          setUsers([]);
          setSelected(null);
          setAdding(null);
          return;
        }
        adminVerified = true;
        setAuthorized(true);
        const result = await client.rpc("get_platform_users", { p_offset: offset }).abortSignal(controller.signal);
        if (!active) return;
        if (result.error || !Array.isArray(result.data)) throw new Error("Users unavailable");
        setUsers(result.data as PlatformUser[]);
      } catch {
        if (active) {
          if (!adminVerified) {
            setAuthorized(false);
            setUsers([]);
            setSelected(null);
            setAdding(null);
          }
          setError(t("Unable to load users. Please try again."));
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; controller.abort(); };
  }, [client, session.user.id, session.access_token, offset, attempt, t, platformAdmin]);

  function refresh(nextOffset = offset) {
    setLoading(true);
    setError("");
    setUsers([]);
    setOffset(nextOffset);
    setAttempt((value) => value + 1);
  }

  if (!authorized || !platformAdmin) return null;
  return (
    <Card title={t("All users (platform admin)")}>
      {demo && <p>{t(demoDeletionMessage)}</p>}
      {loading ? <p role="status">{t("Loading users…")}</p> : error ? (
        <><p role="alert">{error}</p><Button onClick={() => refresh()}>{t("Retry users")}</Button></>
      ) : users.length ? (
        <table aria-label={t("All users (platform admin)")} className="w-full table-fixed text-left">
          <thead className="text-sm text-slate-500">
            <tr className="border-b border-slate-200">
              <th scope="col" className="pb-2 font-medium">{t("Name / email")}</th>
              <th scope="col" className="w-36 pb-2"><span className="sr-only">{t("Actions")}</span></th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => (
              <tr key={user.id} className="border-b border-slate-100 last:border-0">
                <td className="break-words py-3 pr-2">
                  {user.display_name && <p className="font-semibold text-slate-900">{user.display_name}</p>}
                  <p>{accountLabel(user.email) || t("No email address")}</p>
                  {user.username && !usernameFromEmail(user.email) && <p className="text-sm text-slate-500">@{user.username}</p>}
                  <dl className="mt-2 space-y-1 text-sm">
                    <div><dt className="inline font-medium">{t("Created")}: </dt><dd className="inline"><time dateTime={user.created_at}>{formatDateTime(user.created_at)}</time></dd></div>
                    <div><dt className="inline font-medium">{t("Last active")}: </dt><dd className="inline">{user.last_active_at ? <time dateTime={user.last_active_at}>{formatDateTime(user.last_active_at)}</time> : t("No activity recorded")}</dd></div>
                  </dl>
                  {user.groups.length ? <ul aria-label={t("Group memberships")} className="mt-2 text-sm">
                    {user.groups.map((group) => <li key={group.id}>{group.name} · {t(group.role === "admin" ? "Admin" : "Member")}</li>)}
                  </ul> : <p className="mt-2 text-sm">{t("No group memberships")}</p>}
                </td>
                <td className="py-3 align-top">
                  <div className="flex justify-end">
                  <IconButton icon="invite"
                    aria-label={t("Add {name} to a group", { name: user.display_name || accountLabel(user.email) || t("Unnamed account") })}
                    onClick={() => setAdding(user)} />
                  {(user.username || usernameFromEmail(user.email)) && !demo && <IconButton icon="key"
                    aria-label={t("Set a new password for {name}", { name: user.display_name || accountLabel(user.email) })}
                    onClick={() => setResetting(user)} />}
                  <IconButton icon="remove" tone="danger" disabled={demo}
                    aria-label={t("Delete account for {name}", { name: user.display_name || accountLabel(user.email) || t("Unnamed account") })}
                    onClick={() => setSelected(user)} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p>{t("No users on this page.")}</p>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button variant="secondary" disabled={loading || offset === 0} onClick={() => refresh(Math.max(0, offset - pageSize))}>{t("Previous users")}</Button>
        <span>{t("Page {page}", { page: offset / pageSize + 1 })}</span>
        <Button variant="secondary" disabled={loading || !!error || users.length < pageSize} onClick={() => refresh(offset + pageSize)}>{t("Next users")}</Button>
      </div>
      {resetting && <SetPasswordDialog account={resetting} onClose={() => setResetting(null)} />}
      {adding && <AddToGroupDialog account={adding} onCancel={() => setAdding(null)} onAdded={() => { setAdding(null); refresh(); }} />}
      {selected && <DeleteAccountDialog account={selected} onCancel={() => setSelected(null)} onDeleted={() => { setSelected(null); refresh(); }} />}
    </Card>
  );
}
