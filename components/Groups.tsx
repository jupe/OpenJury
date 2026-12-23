"use client";

import EmptyState from "@/components/EmptyState";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useAuth } from "@/components/AuthBoundary";
import { useRealtimeUpdates } from "@/lib/useRealtimeUpdates";
import { CompetitionManager } from "@/components/Competitions";
import GroupAdminPush from "@/components/GroupAdminPush";
import GroupPodium from "@/components/GroupPodium";
import { GroupMembers } from "@/components/Membership";
import Button from "@/components/Button";
import IconButton, { Icon, type IconName } from "@/components/IconButton";
import { TabList, TabPanel } from "@/components/Tabs";
import Card from "@/components/Card";
import { StatusBadge } from "@/components/CompetitionStatus";
import { useNow } from "@/components/CompetitionCard";
import InstallTip from "@/components/InstallTip";
import { useContextLocale, useLocale, useTranslateRef, type Locale } from "@/lib/i18n";
import { failureMessage } from "@/lib/errors";
import { useEffectiveGroupRole, useMemberView } from "@/components/PlatformAdmin";
import { effectiveGroupRole } from "@/lib/view-mode";
import { accountLabel } from "@/lib/usernames";
import { groupTabQuery, groupTabs, resolveGroupTab, type GroupTab } from "@/lib/group-tabs";

type Group = { id: string; name: string; default_locale?: Locale };
type Invitation = { group_id: string; group_name: string; invited_by_name: string | null; created_at: string };

/** Invitations waiting for this account; optional, so an older database without the RPC shows none. */
async function loadInvitations(client: ReturnType<typeof useAuth>["client"], signal: AbortSignal) {
  try {
    const { data, error } = await client.rpc("get_my_group_invitations").abortSignal(signal);
    return error || !Array.isArray(data) ? [] : data as Invitation[];
  } catch {
    return [];
  }
}

/** Invitations sent to an address that already had an account wait for the owner's answer. */
function GroupInvitations({ invitations, onAnswered }: { invitations: Invitation[]; onAnswered: (joinedGroupId?: string) => void }) {
  const { client } = useAuth();
  const { t } = useLocale();
  const [working, setWorking] = useState("");
  const [error, setError] = useState("");

  async function answer(invitation: Invitation, accept: boolean) {
    if (working) return;
    setWorking(invitation.group_id);
    setError("");
    try {
      const { error: answerError } = await client.rpc(accept ? "accept_my_group_invitation" : "decline_my_group_invitation",
        { p_group_id: invitation.group_id });
      if (answerError) throw answerError;
      onAnswered(accept ? invitation.group_id : undefined);
    } catch (failure) {
      setError(t("Unable to answer the invitation: {error}", { error: t(failureMessage(failure)) }));
    } finally {
      setWorking("");
    }
  }

  if (!invitations.length) return null;
  return (
    <Card title={t("Invitations")}>
      <ul className="space-y-3">
        {invitations.map((invitation) => (
          <li key={invitation.group_id} className="space-y-2 border-b border-slate-100 pb-3 last:border-0 last:pb-0">
            <p className="break-words">{invitation.invited_by_name
              ? t("{name} invited you to {group}.", { name: accountLabel(invitation.invited_by_name), group: invitation.group_name })
              : t("You were invited to {group}.", { group: invitation.group_name })}</p>
            <div className="flex flex-wrap gap-3">
              <Button disabled={!!working} onClick={() => void answer(invitation, true)}
                aria-label={t("Accept invitation to {group}", { group: invitation.group_name })}>
                {t(working === invitation.group_id ? "Joining…" : "Accept")}
              </Button>
              <Button variant="secondary" disabled={!!working} onClick={() => void answer(invitation, false)}
                aria-label={t("Decline invitation to {group}", { group: invitation.group_name })}>
                {t("Decline")}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
    </Card>
  );
}
type GroupOverview = {
  id: string;
  my_role: "admin" | "member";
  member_count: number;
  admin_count: number;
  competition_count: number;
  active_competition_count: number;
  /** Drafts in competition_count; admins only. Missing on databases before migration 47. */
  draft_competition_count?: number;
};

type LiveCompetition = {
  id: string;
  group_id: string;
  name: string;
  status: "submission" | "voting";
  submission_deadline: string | null;
  voting_deadline: string | null;
};

/**
 * The caller's competitions open for entries or voting, soonest deadline first;
 * optional, so the group list still shows when they cannot be loaded.
 */
async function loadLiveCompetitions(client: ReturnType<typeof useAuth>["client"], signal: AbortSignal) {
  try {
    const { data, error } = await client.from("competitions")
      .select("id,group_id,name,status,submission_deadline,voting_deadline")
      .in("status", ["submission", "voting"])
      .abortSignal(signal);
    if (error || !Array.isArray(data)) return [];
    const deadline = (competition: LiveCompetition) => Date.parse(phaseDeadline(competition) ?? "") || Number.MAX_SAFE_INTEGER;
    return (data as LiveCompetition[]).sort((a, b) => deadline(a) - deadline(b) || a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

/** The deadline of the phase the competition is in, if it has one. */
function phaseDeadline(competition: LiveCompetition) {
  return competition.status === "submission" ? competition.submission_deadline : competition.voting_deadline;
}

/**
 * A group's live competitions as a light list of links, each with its phase.
 * A phase whose deadline has passed but that is still open says so instead:
 * saves are already refused.
 */
function LiveCompetitions({ competitions, now }: { competitions: LiveCompetition[]; now: number }) {
  const { t, formatDateTime } = useLocale();
  if (!competitions.length) return null;
  return (
    <ul aria-label={t("Live competitions")} className="mt-1 border-l-2 border-slate-100 pl-3">
      {competitions.map((competition) => (
        <li key={competition.id} className="flex min-w-0 items-center gap-2">
          <Link href={`/competition/${encodeURIComponent(competition.id)}`}
            className="inline-flex min-h-11 min-w-0 flex-1 items-center break-words text-sm font-medium text-slate-800 underline decoration-slate-300 underline-offset-2 hover:decoration-slate-600 [overflow-wrap:anywhere]">
            {competition.name}
          </Link>
          {(() => {
            const deadline = phaseDeadline(competition);
            if (!deadline || Date.parse(deadline) > now) return <StatusBadge status={competition.status} compact />;
            return (
              <time dateTime={deadline} title={formatDateTime(deadline)} className="shrink-0 text-xs font-semibold text-amber-800">
                {t(competition.status === "submission" ? "Submission deadline passed" : "Voting deadline passed")}
              </time>
            );
          })()}
        </li>
      ))}
    </ul>
  );
}

/** Counts for the caller's groups; optional, so an older database without the RPC still lists groups. */
async function loadOverviews(client: ReturnType<typeof useAuth>["client"], signal: AbortSignal) {
  try {
    const { data, error } = await client.rpc("get_my_groups").abortSignal(signal);
    if (error || !Array.isArray(data)) return new Map<string, GroupOverview>();
    return new Map((data as GroupOverview[]).map((overview) => [overview.id, overview]));
  } catch {
    return new Map<string, GroupOverview>();
  }
}

/**
 * Member and competition counts for one group, on a single muted line.
 * Members never get drafts counted; an admin viewing as a member leaves them out too.
 */
function GroupStats({ overview, memberView }: { overview: GroupOverview; memberView: boolean }) {
  const { t } = useLocale();
  const members = overview.member_count;
  const competitions = overview.competition_count
    - (effectiveGroupRole(overview.my_role, memberView) === "admin" ? 0 : overview.draft_competition_count ?? 0);
  const active = overview.active_competition_count;
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-slate-500">
      <span className="inline-flex items-center gap-1.5">
        <Icon name="member" className="size-4" />
        {t(members === 1 ? "{count} member" : "{count} members", { count: members })}
      </span>
      <span className="inline-flex items-center gap-1.5">
        <Icon name="trophy" className="size-4" />
        {t(competitions === 1 ? "{count} competition" : "{count} competitions", { count: competitions })}
      </span>
      {active > 0 && (
        <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700">
          <span aria-hidden className="size-2 rounded-full bg-emerald-500" />
          {t("{count} active", { count: active })}
        </span>
      )}
    </p>
  );
}

export function GroupList() {
  const memberView = useMemberView();
  const { client, session } = useAuth();
  const { t } = useLocale();
  const router = useRouter();
  const [groups, setGroups] = useState<Group[]>([]);
  const [overviews, setOverviews] = useState<Map<string, GroupOverview>>(new Map());
  const [live, setLive] = useState<LiveCompetition[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");
  const [createdId, setCreatedId] = useState("");
  const [attempt, setAttempt] = useState(0);
  const mounted = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const now = useNow();
  // Refetches in place: the list and the create button stay while it loads.
  const refresh = useCallback(() => setAttempt((value) => value + 1), []);
  // Every loaded group, also those without live competitions: competition
  // changes arrive on group topics.
  const groupIds = useMemo(() => groups.map((group) => group.id), [groups]);

  useRealtimeUpdates(client, session.user.id, groupIds, refresh);

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    void (async () => {
      try {
        // Joins groups that invited this account's email; failures only delay that.
        await client.rpc("claim_group_invites").abortSignal(controller.signal).then(() => undefined, () => undefined);
        if (!active) return;
        const { data, error } = await client.from("groups").select("id,name").order("name").abortSignal(controller.signal);
        if (!active) return;
        if (error) {
          setError(t("Unable to load groups: {error}", { error: t(error.message) }));
          return;
        }
        setGroups(data || []);
        setError("");
        const [loaded, pending, competitions] = await Promise.all([
          loadOverviews(client, controller.signal), loadInvitations(client, controller.signal),
          loadLiveCompetitions(client, controller.signal),
        ]);
        if (active) {
          setOverviews(loaded);
          setInvitations(pending);
          setLive(competitions);
        }
      } catch {
        if (active) setError(t("Unable to load groups. Please try again."));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; controller.abort(); };
  }, [client, attempt, t]);

  async function createGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (creating || !name.trim()) return;
    setCreating(true);
    setCreateError("");
    setCreatedId("");
    try {
      const { data, error } = await client.rpc("create_group", { group_name: name.trim() });
      if (!mounted.current) return;
      if (error) setCreateError(t("Unable to create group: {error}", { error: t(error.message) }));
      else if (typeof data !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(data)) {
        setCreateError(t("The server returned an invalid group ID. Refresh your groups before trying again."));
      } else {
        setCreatedId(data);
        setName("");
        dialog.current?.close();
        router.push(`/group/${data}`);
      }
    } catch {
      if (mounted.current) setCreateError(t("Unable to create group. Please try again."));
    } finally {
      if (mounted.current) setCreating(false);
    }
  }

  function closeDialog() {
    dialog.current?.close();
    setName("");
    setCreateError("");
  }

  return (
    <>
    <GroupInvitations invitations={invitations} onAnswered={(joined) => {
      if (joined) router.push(`/group/${encodeURIComponent(joined)}`);
      else refresh();
    }} />
    <Card title={t("Groups")}>
      {loading ? <p role="status">{t("Loading groups…")}</p> : error ? (
        <><p role="alert">{error}</p><Button onClick={() => { setLoading(true); setError(""); setAttempt((value) => value + 1); }}>{t("Retry groups")}</Button></>
      ) : groups.length ? (
        <ul aria-label={t("Groups")} className="divide-y divide-slate-100">
          {groups.map((group) => {
            const overview = overviews.get(group.id);
            return (
              <li key={group.id} className="py-2 first:pt-0 last:pb-0">
                <div className="flex items-center gap-3">
                  <div className="min-w-0 flex-1 space-y-0.5 break-words">
                    <Link className="inline-flex min-h-12 max-w-full items-center font-semibold text-slate-900 underline [overflow-wrap:anywhere]" href={`/group/${group.id}`}>{group.name}</Link>
                    {overview && <GroupStats overview={overview} memberView={memberView} />}
                  </div>
                  {effectiveGroupRole(overview?.my_role, memberView) === "admin" && (
                    <span title={t("You are an admin")} className="inline-flex shrink-0 items-center gap-1 rounded-full bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700">
                      <Icon name="admin" className="size-3.5" />
                      {t("Admin")}
                    </span>
                  )}
                </div>
                <LiveCompetitions competitions={live.filter((competition) => competition.group_id === group.id)} now={now} />
              </li>
            );
          })}
        </ul>
      ) : (
        <EmptyState icon="people" tint="photography">
          <p>{t("You do not belong to any groups yet. Open an invite link from a group admin, or create a group below.")}</p>
        </EmptyState>
      )}
      {/* Always there: creating a group needs neither the list nor its loading to finish. */}
      <div className="border-t border-slate-100 pt-4">
        <Button variant="secondary" onClick={() => dialog.current?.showModal()}>{t("Create a group")}</Button>
      </div>
      {createdId && <p role="status">{t("Group created.")} <Link className="underline" href={`/group/${createdId}`}>{t("Open group")}</Link></p>}
      <dialog ref={dialog} aria-labelledby="new-group-title" onClose={() => setCreateError("")} className="app-dialog m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl p-5 shadow-xl">
        <form onSubmit={createGroup} className="space-y-4" aria-busy={creating}>
          <h2 id="new-group-title" className="text-lg font-semibold">{t("New group")}</h2>
          <label className="block">{t("Group name")}
            <input required autoFocus maxLength={100} value={name} onChange={(event) => setName(event.target.value)} className="mt-1 block w-full rounded border border-slate-300 p-2" />
          </label>
          {createError && <p role="alert">{createError}</p>}
          <div className="flex flex-wrap justify-end gap-3">
            <button type="button" onClick={closeDialog} className="min-h-12 cursor-pointer rounded-xl px-4 text-sm font-semibold text-slate-700 hover:bg-slate-100">{t("Cancel")}</button>
            <Button type="submit" disabled={creating || !name.trim()}>{t(creating ? "Creating group…" : "Create group")}</Button>
          </div>
        </form>
      </dialog>
    </Card>
    </>
  );
}

export function GroupDetails({ id }: { id: string }) {
  const memberView = useMemberView();
  const { client, session } = useAuth();
  const { t } = useLocale();
  const translate = useTranslateRef();
  const router = useRouter();
  const [group, setGroup] = useState<Group | null>(null);
  const [overview, setOverview] = useState<GroupOverview | null>(null);
  // The real role is kept; member view hides admin tools without reloading.
  const [role, setRole] = useState<string | null>(null);
  const isAdmin = useEffectiveGroupRole(role) === "admin";
  // Kept while the group reloads, so the page does not switch languages back and forth.
  const [groupLocale, setGroupLocale] = useState<Locale | null>(null);
  useContextLocale(groupLocale);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [saveMessage, setSaveMessage] = useState("");
  const [removeError, setRemoveError] = useState("");
  const [editing, setEditing] = useState(false);
  const [attempt, setAttempt] = useState(0);
  // Join requests wait in the Members tab, so its badge shows them from the other tabs.
  const [joinRequests, setJoinRequests] = useState(0);
  // The URL decides the tab, so a reload or a shared link shows the same one.
  const tab = resolveGroupTab(useSearchParams());
  const removeDialog = useRef<HTMLDialogElement>(null);
  const refresh = useCallback(() => {
    setLoading(true);
    setError("");
    setGroup(null);
    setRole(null);
    setAttempt((value) => value + 1);
  }, []);

  useRealtimeUpdates(client, session.user.id, id, refresh);

  useEffect(() => {
    const controller = new AbortController();
    let active = true;
    // Translated when the answer comes, in the language shown by then.
    const t: typeof translate.current = (message, values) => translate.current(message, values);
    void (async () => {
      try {
        if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return;
        const [groupResult, membershipResult, overviews] = await Promise.all([
          client.from("groups").select("id,name,default_locale").eq("id", id).abortSignal(controller.signal).maybeSingle(),
          client.from("group_members").select("role").eq("group_id", id).eq("user_id", session.user.id).abortSignal(controller.signal).maybeSingle(),
          loadOverviews(client, controller.signal),
        ]);
        if (!active) return;
        if (groupResult.error) setError(t("Unable to load group: {error}", { error: t(groupResult.error.message) }));
        else if (membershipResult.error) setError(t("Unable to check group access: {error}", { error: t(membershipResult.error.message) }));
        else {
          setGroup(groupResult.data);
          setGroupLocale(groupResult.data?.default_locale ?? null);
          setOverview(overviews.get(id) ?? null);
          setName(groupResult.data?.name ?? "");
          setRole(membershipResult.data?.role ?? null);
        }
      } catch {
        if (active) setError(t("Unable to load group. Please try again."));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; controller.abort(); };
  }, [client, id, session.user.id, attempt, translate]);

  async function renameGroup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving || !name.trim() || !group) return;
    setSaving(true);
    setSaveError("");
    setSaveMessage("");
    try {
      const { error: rpcError } = await client.rpc("rename_group", {
        p_group_id: group.id,
        p_name: name.trim(),
      });
      if (rpcError) setSaveError(t("Unable to rename group: {error}", { error: t(rpcError.message) }));
      else {
        setGroup({ ...group, name: name.trim() });
        setName(name.trim());
        setSaveMessage("Group name updated.");
        setEditing(false);
      }
    } catch {
      setSaveError(t("Unable to rename group. Please try again."));
    } finally {
      setSaving(false);
    }
  }

  async function changeGroupLocale(locale: Locale) {
    if (saving || !group || locale === group.default_locale) return;
    setSaving(true);
    setSaveError("");
    setSaveMessage("");
    try {
      const { error: rpcError } = await client.rpc("set_group_default_locale", {
        p_group_id: group.id,
        p_locale: locale,
      });
      if (rpcError) setSaveError(t("Unable to change the group language: {error}", { error: t(rpcError.message) }));
      else {
        setGroup({ ...group, default_locale: locale });
        setGroupLocale(locale);
        // A key, so the message follows the page if it switches to the new language.
        setSaveMessage("Group language updated.");
      }
    } catch {
      setSaveError(t("Unable to change the group language. Please try again."));
    } finally {
      setSaving(false);
    }
  }

  function startEditing() {
    setSaveError("");
    setSaveMessage("");
    setEditing(true);
  }

  function cancelEditing() {
    setName(group?.name ?? "");
    setSaveError("");
    setEditing(false);
  }

  function openRemoveDialog() {
    setRemoveError("");
    removeDialog.current?.showModal();
  }

  async function deleteGroup() {
    if (saving || !group) return;
    setSaving(true);
    setRemoveError("");
    try {
      const { error: rpcError } = await client.rpc("delete_group", {
        p_group_id: group.id,
      });
      if (rpcError) setRemoveError(t("Unable to remove group: {error}", { error: t(rpcError.message) }));
      else router.push("/dashboard");
    } catch {
      setRemoveError(t("Unable to remove group. Please try again."));
    } finally {
      setSaving(false);
    }
  }

  if (loading) return <p role="status">{t("Loading group…")}</p>;
  if (error) return <Card title={t("Group unavailable")}><p role="alert">{error}</p><Button onClick={() => { setLoading(true); setGroup(null); setError(""); setAttempt((value) => value + 1); }}>{t("Retry group")}</Button></Card>;
  if (!group) return <Card title={t("Group not found or access denied")}><p>{t("This group does not exist, or you are not a member.")}</p><Link href="/dashboard" className="underline">{t("Back to your groups")}</Link></Card>;
  const tabItems: Record<GroupTab, { label: string; icon: IconName; count?: number; countLabel?: string }> = {
    competitions: { label: t("Competitions"), icon: "trophy" },
    members: {
      label: t("Members"), icon: "people",
      ...(joinRequests > 0 && { count: joinRequests, countLabel: t("Wants to join ({count})", { count: joinRequests }) }),
    },
    settings: { label: t("Settings"), icon: "settings" },
  };
  function selectTab(next: GroupTab) {
    // As on the competition admin page: replace, so tabs do not fill the Back
    // button's history, with a null state so Next.js syncs useSearchParams.
    window.history.replaceState(null, "", groupTabQuery(window.location.search, next));
  }

  return (
    <>
      <InstallTip />
      {isAdmin && <h1 className="text-3xl font-bold break-words">{group.name}</h1>}
      {overview && <GroupStats overview={overview} memberView={memberView} />}
      {isAdmin && (
        <TabList label={t("Group admin sections")} idPrefix="group-admin" selected={tab} onSelect={selectTab}
          tabs={groupTabs.map((tabId) => ({ id: tabId, ...tabItems[tabId] }))} />
      )}
      {/* Members see only this, without tabs. One element for both, so member view switches without reloading. */}
      <TabPanel idPrefix="group-admin" id="competitions" selected={!isAdmin || tab === "competitions"} standalone={!isAdmin}>
        <GroupPodium groupId={id} />
        <CompetitionManager groupId={id} visible={!isAdmin || tab === "competitions"} />
      </TabPanel>
      {isAdmin && <TabPanel idPrefix="group-admin" id="members" selected={tab === "members"}>
        <GroupMembers groupId={id} groupName={group.name} onJoinRequests={setJoinRequests} />
      </TabPanel>}
      {isAdmin && <TabPanel idPrefix="group-admin" id="settings" selected={tab === "settings"}>
        <Card title={t("Group settings")}>
          {editing ? (
            <form onSubmit={renameGroup} onKeyDown={(event) => { if (event.key === "Escape") cancelEditing(); }} className="flex items-center gap-1" aria-busy={saving}>
              <input aria-label={t("Group name")} autoFocus required maxLength={100} value={name} onChange={(event) => setName(event.target.value)} className="block min-h-12 min-w-0 flex-1 rounded border border-slate-300 p-2" />
              <IconButton type="submit" icon="save" tone="primary" aria-label={t(saving ? "Saving…" : "Save group name")} disabled={saving || !name.trim() || name.trim() === group.name} />
              <IconButton icon="cancel" aria-label={t("Cancel")} disabled={saving} onClick={cancelEditing} />
            </form>
          ) : (
            <div className="flex items-center gap-1">
              <p className="min-w-0 flex-1 break-words font-semibold text-slate-900">{group.name}</p>
              <IconButton icon="edit" aria-label={t("Rename group")} disabled={saving} onClick={startEditing} />
              <IconButton icon="remove" tone="danger" aria-label={t("Remove group")} disabled={saving} onClick={openRemoveDialog} />
            </div>
          )}
          <div className="space-y-1 border-t border-slate-100 pt-4">
            <label className="block font-semibold text-slate-900">{t("Group language")}
              <select value={group.default_locale ?? "fi"} disabled={saving} aria-describedby="group-language-help"
                onChange={(event) => void changeGroupLocale(event.target.value as Locale)}
                className="mt-1 block min-h-12 w-full cursor-pointer rounded border border-slate-300 p-2 font-normal sm:w-auto">
                <option value="fi" lang="fi">Suomi</option>
                <option value="en" lang="en">English</option>
              </select>
            </label>
            <p id="group-language-help" className="text-sm text-slate-600">{t("Members who haven't chosen their own language see the group's pages in this language. Group emails use it too.")}</p>
          </div>
          <GroupAdminPush groupId={group.id} />
          {saveError && <p role="alert">{saveError}</p>}
          {saveMessage && <p role="status">{t(saveMessage)}</p>}
        </Card>
        <dialog ref={removeDialog} aria-labelledby="remove-group-title" onClose={() => setRemoveError("")} className="app-dialog m-auto w-[min(28rem,calc(100vw-2rem))] rounded-2xl p-5 shadow-xl">
          <div className="space-y-4" aria-busy={saving}>
            <h2 id="remove-group-title" className="text-lg font-semibold">{t("Remove “{name}”?", { name: group.name })}</h2>
            <p className="text-slate-600">{t("Removing a group permanently deletes its competitions and other group data. Groups with disqualification audit records cannot be removed.")}</p>
            <p className="text-slate-600">{t("This cannot be undone.")}</p>
            {removeError && <p role="alert">{removeError}</p>}
            <div className="flex flex-wrap justify-end gap-3">
              <button type="button" onClick={() => removeDialog.current?.close()} className="min-h-12 cursor-pointer rounded-xl px-4 text-sm font-semibold text-slate-700 hover:bg-slate-100">{t("Cancel")}</button>
              <Button className="bg-red-700 hover:bg-red-800 active:bg-red-900" disabled={saving} onClick={deleteGroup}>
                {t(saving ? "Working…" : "Remove group")}
              </Button>
            </div>
          </div>
        </dialog>
      </TabPanel>}
    </>
  );
}
