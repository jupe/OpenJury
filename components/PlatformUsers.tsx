"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import AddToGroupDialog from "@/components/AddToGroupDialog";
import { useAuth } from "@/components/AuthBoundary";
import Button from "@/components/Button";
import Card from "@/components/Card";
import DeleteAccountDialog, { demoDeletionMessage } from "@/components/DeleteAccountDialog";
import IconButton, { Icon } from "@/components/IconButton";
import { useNow } from "@/components/CompetitionCard";
import { usePlatformAdminStatus } from "@/components/PlatformAdmin";
import { DisclosureName, detailsRowClass, summaryRowClass, useShortDate } from "@/components/PlatformTable";
import SetPasswordDialog from "@/components/SetPasswordDialog";
import { useLocale } from "@/lib/i18n";
import { timeAgo } from "@/lib/relativeTime";
import { usageMode } from "@/lib/usage-mode";
import { accountLabel, usernameFromEmail } from "@/lib/usernames";

type PlatformUser = {
  id: string;
  email: string | null;
  display_name: string | null;
  created_at: string;
  last_active_at: string | null;
  groups: { id: string; name: string; role: "admin" | "member" }[];
  username?: string | null;
  /** From migration 50: the latest sign-in, and the latest activity ping. */
  last_sign_in_at?: string | null;
  last_seen_at?: string | null;
  /** From migration 56: the latest activity in the installed app, and in a browser. */
  last_app_at?: string | null;
  last_browser_at?: string | null;
};

const pageSize = 100;
/** Pages record activity every minute while visible, so this allows two missed pings. */
export const ONLINE_WINDOW = 3 * 60_000;

export function isOnline(user: Pick<PlatformUser, "last_seen_at">, now: number) {
  return !!user.last_seen_at && now - Date.parse(user.last_seen_at) < ONLINE_WINDOW;
}

export default function PlatformUsers() {
  const { client, demo, session } = useAuth();
  const { t, locale, formatDateTime } = useLocale();
  const now = useNow();
  const [expanded, setExpanded] = useState<string | null>(null);
  const shortDate = useShortDate();
  const name = (user: PlatformUser) => user.display_name || accountLabel(user.email) || t("Unnamed account");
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
  // Every users request takes a number; only the latest one may update the
  // list, so a slow earlier poll or load never overwrites newer data.
  const usersRequest = useRef(0);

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
        const request = ++usersRequest.current;
        const result = await client.rpc("get_platform_users", { p_offset: offset }).abortSignal(controller.signal);
        if (!active || request !== usersRequest.current) return;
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

  // Presence goes stale as the clock moves: re-read this page every minute
  // while it is visible, in place, keeping open rows and scroll position.
  useEffect(() => {
    if (!authorized || !platformAdmin || loading || error) return;
    let active = true;
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const request = ++usersRequest.current;
      void client.rpc("get_platform_users", { p_offset: offset }).then((result) => {
        if (active && request === usersRequest.current && !result.error && Array.isArray(result.data)) {
          setUsers(result.data as PlatformUser[]);
        }
      }, () => undefined);
    }, 60_000);
    return () => { active = false; window.clearInterval(timer); };
  }, [client, authorized, platformAdmin, loading, error, offset]);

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
        <table aria-label={t("All users (platform admin)")} className="platform-table w-full table-fixed text-left text-sm">
          {/* Fixed column widths. Under 480 px Created stays in place as an invisible zero-width column, so the other cells keep their columns and an open details row (which spans all five) gives it no space. */}
          <colgroup>
            <col />
            <col className="w-8 max-[379px]:w-6 sm:w-20" />
            <col className="w-8 max-[379px]:w-6 sm:w-24" />
            <col className="w-20 max-[479px]:w-0 sm:w-24" />
            <col className="w-22 sm:w-36" />
          </colgroup>
          <thead className="text-xs text-slate-500">
            <tr className="border-b border-slate-200">
              <th scope="col" className="pb-2 font-medium">{t("Name")}</th>
              <th scope="col" className="pb-2 text-center font-medium">
                <span className="sr-only sm:not-sr-only">{t("Online")}</span>
                <span aria-hidden="true" className="sm:hidden">●</span>
              </th>
              <th scope="col" className="pb-2 text-center font-medium sm:text-left">
                <span className="sr-only sm:not-sr-only">{t("Used as")}</span>
              </th>
              <th scope="col" className="pb-2 whitespace-nowrap font-medium overflow-hidden max-[479px]:invisible max-[479px]:p-0">{t("Created")}</th>
              <th scope="col" className="pb-2 font-medium">{t("Last sign-in")}</th>
            </tr>
          </thead>
          <tbody>
            {users.map((user) => {
              const open = expanded === user.id;
              const online = isOnline(user, now);
              const mode = usageMode(user);
              const modeLabel = t(mode === "app" ? "App" : mode === "browser" ? "Browser" : "Not known yet");
              const detailsId = `platform-user-${user.id}`;
              const signedIn = user.last_sign_in_at ?? null;
              const ago = signedIn ? timeAgo(locale, now - Date.parse(signedIn)) : null;
              return (
                <Fragment key={user.id}>
                  <tr className={summaryRowClass(open)}>
                    <td className="py-0.5 pr-2">
                      <DisclosureName open={open} controls={detailsId} onToggle={() => setExpanded(open ? null : user.id)}>
                        {name(user)}
                      </DisclosureName>
                    </td>
                    <td className="text-center">
                      <span
                        title={t(online ? "Online" : "Offline")}
                        // Filled when online, hollow when not: the shape tells them apart, not only colour.
                        className={`presence inline-block size-3 rounded-full border-2 ${online ? "presence-online border-emerald-600 bg-emerald-600" : "presence-offline border-slate-500 bg-transparent"}`}
                      />
                      <span className="sr-only">{t(online ? "Online" : "Offline")}</span>
                    </td>
                    <td className="text-slate-600">
                      <span title={modeLabel} className="flex items-center justify-center gap-1 sm:justify-start">
                        {mode ? <Icon name={mode === "app" ? "app" : "globe"} className="size-4 shrink-0" />
                          : <span aria-hidden="true" className="text-slate-400">–</span>}
                        <span className={mode ? "sr-only sm:not-sr-only" : "sr-only"}>{modeLabel}</span>
                      </span>
                    </td>
                    <td className="whitespace-nowrap pr-2 tabular-nums text-slate-600 overflow-hidden max-[479px]:invisible max-[479px]:p-0">
                      <time dateTime={user.created_at} title={formatDateTime(user.created_at)}>{shortDate(user.created_at)}</time>
                    </td>
                    <td className="truncate text-slate-600">
                      {signedIn
                        ? <time dateTime={signedIn} title={formatDateTime(signedIn)}>{ago ?? shortDate(signedIn)}</time>
                        : <span className="text-slate-400">{t("Never")}</span>}
                    </td>
                  </tr>
                  <tr id={detailsId} hidden={!open} className={detailsRowClass}>
                    <td colSpan={5} className="px-2 pb-3">
                      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                        <dt className="font-medium">{t("Email")}</dt>
                        <dd className="break-words">{accountLabel(user.email) || t("No email address")}</dd>
                        {user.username && !usernameFromEmail(user.email) && <>
                          <dt className="font-medium">{t("Username")}</dt>
                          <dd>@{user.username}</dd>
                        </>}
                        <dt className="font-medium">{t("Created")}</dt>
                        <dd><time dateTime={user.created_at}>{formatDateTime(user.created_at)}</time></dd>
                        <dt className="font-medium">{t("Last active")}</dt>
                        <dd>{user.last_active_at ? <time dateTime={user.last_active_at}>{formatDateTime(user.last_active_at)}</time> : t("No activity recorded")}</dd>
                        <dt className="font-medium">{t("In the app")}</dt>
                        <dd>{user.last_app_at ? <time dateTime={user.last_app_at}>{formatDateTime(user.last_app_at)}</time> : t("No use recorded")}</dd>
                        <dt className="font-medium">{t("In a browser")}</dt>
                        <dd>{user.last_browser_at ? <time dateTime={user.last_browser_at}>{formatDateTime(user.last_browser_at)}</time> : t("No use recorded")}</dd>
                        <dt className="font-medium">{t("Groups")}</dt>
                        <dd>
                          {user.groups.length ? <ul aria-label={t("Group memberships")}>
                            {user.groups.map((group) => <li key={group.id}>{group.name} · {t(group.role === "admin" ? "Admin" : "Member")}</li>)}
                          </ul> : t("No group memberships")}
                        </dd>
                      </dl>
                      <div className="mt-2 flex flex-wrap gap-1">
                        <IconButton icon="invite"
                          aria-label={t("Add {name} to a group", { name: name(user) })}
                          onClick={() => setAdding(user)} />
                        {(user.username || usernameFromEmail(user.email)) && !demo && <IconButton icon="key"
                          aria-label={t("Set a new password for {name}", { name: user.display_name || accountLabel(user.email) })}
                          onClick={() => setResetting(user)} />}
                        {!demo && <IconButton icon="remove" tone="danger"
                          aria-label={t("Delete account for {name}", { name: name(user) })}
                          onClick={() => setSelected(user)} />}
                      </div>
                    </td>
                  </tr>
                </Fragment>
              );
            })}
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
