"use client";

import { Fragment, useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { QRCodeSVG } from "qrcode.react";
import { useAuth } from "@/components/AuthBoundary";
import { useRealtimeUpdates } from "@/lib/useRealtimeUpdates";
import { failureMessage } from "@/lib/errors";
import { noteInstallTrigger } from "@/lib/install-timing";
import { useContextLocale, useLocale, useTranslateRef } from "@/lib/i18n";
import Button, { ButtonLink } from "@/components/Button";
import Card from "@/components/Card";
import IconButton, { Icon, IconLink } from "@/components/IconButton";
import { statusLabel } from "@/components/CompetitionStatus";
import { accountLabel } from "@/lib/usernames";
import { usePlatformAdminStatus } from "@/components/PlatformAdmin";
import { DisclosureName, detailsRowClass, summaryRowClass, useShortDate } from "@/components/PlatformTable";

// Sign-in links always return to /dashboard, so an invite opened while signed
// out is remembered here and resumed from the dashboard.
const PENDING_INVITE_KEY = "openjury:pending-invite";
const INVITE_TOKEN = /^[0-9a-f]{64}$/;

function readPendingInvite() {
  try {
    return window.localStorage.getItem(PENDING_INVITE_KEY);
  } catch {
    return null;
  }
}

function writePendingInvite(token: string | null) {
  try {
    if (token) window.localStorage.setItem(PENDING_INVITE_KEY, token);
    else window.localStorage.removeItem(PENDING_INVITE_KEY);
  } catch {
    // Without storage the invite link simply has to be opened again.
  }
}

/** Drops a remembered invite, e.g. once its group has been joined another way. */
export function forgetPendingInvite() {
  writePendingInvite(null);
}

export function RememberInvite({ token }: { token: string }) {
  useEffect(() => {
    if (INVITE_TOKEN.test(token)) writePendingInvite(token);
  }, [token]);
  return null;
}

/** Sends a member who signed in from an invite link back to that invite. */
export function ResumePendingInvite() {
  const router = useRouter();
  useEffect(() => {
    const token = readPendingInvite();
    if (token && INVITE_TOKEN.test(token)) router.replace(`/invite/${token}`);
    else if (token) writePendingInvite(null);
  }, [router]);
  return null;
}

type InviteDetails = { group_id: string; group_name: string; is_member: boolean; is_pending?: boolean; requires_approval?: boolean; default_locale?: string };

export function InviteAcceptance({ token }: { token: string }) {
  const { t } = useLocale();
  const { client, session } = useAuth();
  const router = useRouter();
  const [invite, setInvite] = useState<InviteDetails | null>(null);
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => setAttempt((value) => value + 1), []);
  const [loading, setLoading] = useState(true);
  const [joining, setJoining] = useState(false);
  // Loading the invite and joining fail separately: a later load that works
  // clears only its own error.
  const [loadError, setLoadError] = useState("");
  const [error, setError] = useState("");
  // Visitors without their own language choice see the group's.
  useContextLocale(invite?.default_locale);
  const translate = useTranslateRef();
  // Members follow the group's changes, such as its language; nonmembers
  // cannot subscribe to the private group topic.
  useRealtimeUpdates(client, session.user.id, invite?.is_member ? invite.group_id : null, refresh);

  useEffect(() => {
    writePendingInvite(null);
    let active = true;
    // Translated when the answer comes, in the language shown by then.
    const t: typeof translate.current = (message, values) => translate.current(message, values);
    void (async () => {
      try {
        if (!INVITE_TOKEN.test(token)) return;
        const { data, error: inviteError } = await client.rpc("get_group_invite", { p_token: token });
        if (!active) return;
        if (inviteError) setLoadError(t("Unable to open this invite: {error}", { error: t(inviteError.message) }));
        else {
          setLoadError("");
          setInvite(((data || []) as InviteDetails[])[0] || null);
        }
      } catch {
        if (active) setLoadError(t("Unable to open this invite. Please try again."));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [client, token, attempt, translate]);

  async function join() {
    if (joining) return;
    setJoining(true);
    setError("");
    try {
      const { data, error: joinError } = await client.rpc("use_group_invite", { p_token: token });
      if (joinError) throw joinError;
      const result = ((data || []) as { group_id: string; status: string }[])[0];
      if (!result) throw new Error("This invite link is invalid or has expired.");
      if (result.status === "pending") {
        setInvite({ ...invite!, is_pending: true });
        setJoining(false);
        return;
      }
      noteInstallTrigger("joined-group");
      router.push(`/group/${encodeURIComponent(result.group_id)}`);
    } catch (failure) {
      setError(t("Unable to join the group: {error}", { error: t(failureMessage(failure)) }));
      setJoining(false);
    }
  }

  if (loading) return <p role="status">{t("Opening invite…")}</p>;
  if (!invite) {
    return (
      <Card title={t("Invite unavailable")}>
        {loadError ? <p role="alert">{loadError}</p> : <p>{t("This invite link is invalid or has expired. Ask a group admin for a new one.")}</p>}
        <ButtonLink href="/dashboard">{t("Go to your groups")}</ButtonLink>
      </Card>
    );
  }
  if (invite.is_member) {
    return (
      <Card title={invite.group_name}>
        <p>{t("You are already a member of this group.")}</p>
        <ButtonLink href={`/group/${encodeURIComponent(invite.group_id)}`}>{t("Open group")}</ButtonLink>
      </Card>
    );
  }
  if (invite.is_pending) {
    return (
      <Card title={invite.group_name}>
        <p role="status">{t("Your request to join is waiting for a group admin's approval. The group appears in your groups once it is approved.")}</p>
        <ButtonLink href="/dashboard">{t("Go to your groups")}</ButtonLink>
      </Card>
    );
  }
  return (
    <Card title={t("Join {group}", { group: invite.group_name })}>
      <p>{t("You have been invited to this group. After joining, you can take part in its competitions as a participant or as audience.")}</p>
      {invite.requires_approval && <p>{t("A group admin approves new members before they join.")}</p>}
      {loadError && <p role="alert">{loadError}</p>}
      {error && <p role="alert">{error}</p>}
      <Button disabled={joining} onClick={() => void join()}>{t(joining ? "Joining…" : invite.requires_approval ? "Request to join" : "Join group")}</Button>
    </Card>
  );
}

/** Waiting join requests of the signed-in account, shown on the dashboard. */
export function MyJoinRequests() {
  const { t, formatDateTime } = useLocale();
  const { client } = useAuth();
  const [requests, setRequests] = useState<{ group_id: string; group_name: string; requested_at: string }[]>([]);
  const [error, setError] = useState("");
  const [working, setWorking] = useState("");

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const { data, error: listError } = await client.rpc("get_my_group_join_requests");
        if (active && !listError && Array.isArray(data)) setRequests(data);
      } catch {
        // Requests are informational; the dashboard works without them.
      }
    })();
    return () => { active = false; };
  }, [client]);

  async function withdraw(groupId: string) {
    if (working) return;
    setWorking(groupId);
    setError("");
    try {
      const { error: withdrawError } = await client.rpc("withdraw_group_join_request", { p_group_id: groupId });
      if (withdrawError) throw withdrawError;
      setRequests((current) => current.filter((request) => request.group_id !== groupId));
    } catch (failure) {
      setError(t("Unable to withdraw the request: {error}", { error: t(failureMessage(failure)) }));
    } finally {
      setWorking("");
    }
  }

  if (!requests.length) return null;
  return (
    <Card title={t("Waiting for approval")}>
      <ul className="space-y-2">
        {requests.map((request) => (
          <li key={request.group_id} className="flex items-center justify-between gap-2">
            <span className="min-w-0 break-words">
              <span className="block font-semibold text-slate-900">{request.group_name}</span>
              <span className="block text-sm text-slate-500">{t("Requested {date}", { date: formatDateTime(request.requested_at) })}</span>
            </span>
            <IconButton icon="cancel" tone="danger" disabled={!!working}
              aria-label={t("Withdraw request to join {group}", { group: request.group_name })} onClick={() => void withdraw(request.group_id)} />
          </li>
        ))}
      </ul>
      {error && <p role="alert">{error}</p>}
    </Card>
  );
}

type Member = {
  user_id: string; email: string; display_name?: string; role: "admin" | "member";
  joined_via_invite_id?: string | null; joined_via_invite_created_at?: string | null; joined_via_invite_revoked?: boolean | null;
};
type JoinRequest = { user_id: string; email: string; display_name?: string | null; requested_at: string; invite_created_at?: string | null };
type EmailInvite = { email: string; created_at: string; registered?: boolean };
type InviteLink = {
  id: string; token: string; created_at: string; expires_at: string;
  max_uses?: number | null; use_count?: number; requires_approval?: boolean;
};

export function GroupMembers({ groupId, groupName, onJoinRequests }: {
  groupId: string;
  groupName?: string;
  /** Told how many people wait for approval, each time the members load. Must be stable. */
  onJoinRequests?: (count: number) => void;
}) {
  const { t, formatDateTime } = useLocale();
  const { client, session } = useAuth();
  const platformAdmin = usePlatformAdminStatus() === "authorized";
  const [members, setMembers] = useState<Member[]>([]);
  const [emailInvites, setEmailInvites] = useState<EmailInvite[]>([]);
  const [links, setLinks] = useState<InviteLink[]>([]);
  const [requests, setRequests] = useState<JoinRequest[]>([]);
  const [linkLimit, setLinkLimit] = useState("");
  const [linkApproval, setLinkApproval] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [inviteMessage, setInviteMessage] = useState("");
  // Feedback for the invite form appears beside it; everything else below the card.
  const [feedbackAtForm, setFeedbackAtForm] = useState(false);
  const [working, setWorking] = useState("");
  const [email, setEmail] = useState("");
  const [copied, setCopied] = useState("");
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => setAttempt((value) => value + 1), []);

  useRealtimeUpdates(client, session.user.id, groupId, refresh);
  const translate = useTranslateRef();

  useEffect(() => {
    let active = true;
    // Translated when the answer comes, in the language shown by then.
    const t: typeof translate.current = (message, values) => translate.current(message, values);
    void (async () => {
      try {
        const [memberResult, emailResult, linkResult, requestResult] = await Promise.all([
          client.rpc("get_group_members", { p_group_id: groupId }),
          client.rpc("get_group_email_invites", { p_group_id: groupId }),
          client.rpc("get_group_invite_links", { p_group_id: groupId }),
          // Optional: without it, the card still manages members and links.
          Promise.resolve(client.rpc("get_group_join_requests", { p_group_id: groupId })).catch(() => ({ data: [], error: null })),
        ]);
        if (!active) return;
        const failure = memberResult.error || emailResult.error || linkResult.error;
        if (failure) {
          setError(t("Unable to load members: {error}", { error: t(failure.message) }));
          return;
        }
        setError("");
        setMembers((memberResult.data || []) as Member[]);
        setEmailInvites((emailResult.data || []) as EmailInvite[]);
        setLinks((linkResult.data || []) as InviteLink[]);
        const waiting = !requestResult.error && Array.isArray(requestResult.data) ? requestResult.data as JoinRequest[] : [];
        setRequests(waiting);
        onJoinRequests?.(waiting.length);
      } catch {
        if (active) setError(t("Unable to load members. Please try again."));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => { active = false; };
  }, [client, groupId, attempt, translate, onJoinRequests, session.user.user_metadata.display_name]);

  async function act(key: string, label: string, run: () => PromiseLike<{ error: unknown }>) {
    if (working) return;
    setWorking(key);
    setActionError("");
    setInviteMessage("");
    setFeedbackAtForm(key === "invite");
    try {
      const { error: rpcError } = await run();
      if (rpcError) throw rpcError;
      refresh();
      return true;
    } catch (failure) {
      setActionError(t("Unable to {action}: {error}", { action: t(label), error: t(failureMessage(failure)) }));
    } finally {
      setWorking("");
    }
    return false;
  }

  async function sendInvitation(address: string) {
    if (session.access_token.startsWith("demo-")) {
      return client.rpc("invite_group_member_by_email", { p_group_id: groupId, p_email: address });
    }
    const { data, error: sessionError } = await client.auth.getSession();
    if (sessionError || !data.session) return { error: new Error(t("Authentication required")) };
    const response = await fetch(`/api/groups/${encodeURIComponent(groupId)}/invite`, {
      method: "POST",
      headers: {
        Authorization: ["Bearer", data.session.access_token].join(" "),
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: address }),
    });
    const result = await response.json();
    if (result.invited) refresh();
    return { error: response.ok && result.emailSent
      ? null : new Error(t(result.error || "Unable to invite member")) };
  }

  async function sendAndReportInvitation(key: string, address: string) {
    const sent = await act(key, "invite member", () => sendInvitation(address));
    if (sent) {
      setInviteMessage(session.access_token.startsWith("demo-")
        ? t("Invite saved for {email}. They can join when they sign in with this address.", { email: address })
        : t("Invitation email sent to {email}.", { email: address }));
    }
    return sent;
  }

  async function invite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const address = email.trim();
    if (!address) return;
    if (await sendAndReportInvitation("invite", address)) setEmail("");
  }

  async function copy(link: InviteLink) {
    try {
      await navigator.clipboard.writeText(inviteUrl(link.token));
      setCopied(link.id);
    } catch {
      setFeedbackAtForm(false);
      setActionError(t("Unable to copy automatically. Select the link and copy it instead."));
    }
  }

  const limitValue = linkLimit.trim() ? Number(linkLimit) : null;
  const validLimit = limitValue === null || (Number.isInteger(limitValue) && limitValue >= 1 && limitValue <= 10000);

  async function createLink() {
    if (!validLimit) return;
    // Only options that differ from the defaults are sent, so older backends keep working.
    const options = {
      ...(limitValue !== null ? { p_max_uses: limitValue } : {}),
      ...(linkApproval ? { p_requires_approval: true } : {}),
    };
    if (await act("link", "create invite link", () => client.rpc("create_group_invite", { p_group_id: groupId, ...options }))) {
      setLinkLimit("");
      setLinkApproval(false);
    }
  }

  async function share(link: InviteLink) {
    const url = inviteUrl(link.token);
    const text = groupName ? t("Join {group} on OpenJury:", { group: groupName }) : t("Join our group on OpenJury:");
    try {
      if (navigator.share) {
        await navigator.share({ title: "OpenJury", text, url });
        return;
      }
    } catch (failure) {
      // Closing the share sheet is not an error.
      if (failure instanceof DOMException && failure.name === "AbortError") return;
    }
    window.open(`https://wa.me/?text=${encodeURIComponent(`${text} ${url}`)}`, "_blank", "noopener,noreferrer");
  }

  const adminCount = members.filter((member) => member.role === "admin").length;
  // Joined members, join requests, and invitations each get a counted heading row.
  const sectionHeading = (label: string) => (
    <tr className="border-b border-slate-200">
      <th scope="rowgroup" colSpan={3} className="pt-3 pb-1 text-sm font-semibold text-slate-700">{label}</th>
    </tr>
  );
  const inviteUrl = (token: string) => `${window.location.origin}/invite/${token}`;

  const feedback = <>
    {actionError && <p role="alert">{actionError}</p>}
    {inviteMessage && <p role="status">{inviteMessage}</p>}
  </>;

  if (loading) return <p role="status">{t("Loading members…")}</p>;
  if (error) return <Card title={t("Members")}><p role="alert">{error}</p><Button onClick={refresh}>{t("Retry members")}</Button></Card>;

  return (
    <Card title={t("Members")}>
      <table className="w-full table-fixed text-left">
        <thead className="text-sm text-slate-500">
          <tr className="border-b border-slate-200">
            <th scope="col" className="w-12 pb-2 font-medium"><span className="sr-only">{t("Role")}</span></th>
            <th scope="col" className="pb-2 font-medium">{t("Name / email")}</th>
            <th scope="col" className="w-24 pb-2 text-right font-medium"><span className="sr-only">{t("Actions")}</span></th>
          </tr>
        </thead>
        <tbody>
          {sectionHeading(t("Joined ({count})", { count: members.length }))}
          {members.map((member) => {
            const self = member.user_id === session.user.id;
            const lastAdmin = member.role === "admin" && adminCount === 1;
            const roleLabel = t(member.role === "admin" ? "Group admin" : "Member");
            return (
              <tr key={member.user_id} className="border-b border-slate-100 last:border-0">
                <td className="py-1">
                  <span role="img" aria-label={roleLabel} title={roleLabel} className={`inline-flex size-9 items-center justify-center rounded-full ${member.role === "admin" ? "bg-indigo-100 text-indigo-700" : "bg-slate-100 text-slate-500"}`}>
                    <Icon name={member.role} />
                  </span>
                </td>
                <td className="break-words py-1 pr-2 text-slate-900">
                  {member.display_name?.trim() || accountLabel(member.email)}{self && ` (${t("you")})`}
                  {member.display_name?.trim() && <span className="block text-sm break-all text-slate-500">{accountLabel(member.email)}</span>}
                  {member.joined_via_invite_created_at && <span className="block text-xs text-slate-500">
                    {t(member.joined_via_invite_revoked ? "Joined via a link created {date}, no longer active" : "Joined via a link created {date}", { date: formatDateTime(member.joined_via_invite_created_at) })}
                  </span>}
                </td>
                <td className="py-1">
                  <div className="flex justify-end">
                    {member.role === "member" ? (
                      <IconButton icon="promote" disabled={!!working} aria-label={t("Make {email} a group admin", { email: member.email })} onClick={() => void act(member.user_id, "change role", () =>
                        client.rpc("set_group_member_role", { p_group_id: groupId, p_user_id: member.user_id, p_role: "admin" }))} />
                    ) : lastAdmin ? (
                      // The only admin cannot step down or be removed, so offer neither.
                      <span className="size-12 shrink-0" />
                    ) : (
                      <IconButton icon="demote" disabled={!!working} aria-label={t("Remove group admin role from {email}", { email: member.email })} onClick={() => {
                        if (self && !window.confirm(t("Stop being a group admin? You will lose access to group management."))) return;
                        void act(member.user_id, "change role", () =>
                          client.rpc("set_group_member_role", { p_group_id: groupId, p_user_id: member.user_id, p_role: "member" }));
                      }} />
                    )}
                    {self || lastAdmin ? <span className="size-12 shrink-0" /> : (
                      <IconButton icon="removeMember" tone="danger" disabled={!!working} aria-label={t("Remove {email} from the group", { email: member.email })} onClick={() => {
                        if (!window.confirm(t("Remove {email} from this group?", { email: member.email }))) return;
                        void act(member.user_id, "remove member", () =>
                          client.rpc("remove_group_member", { p_group_id: groupId, p_user_id: member.user_id }));
                      }} />
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
        {requests.length > 0 && (
          <tbody>
            {sectionHeading(t("Wants to join ({count})", { count: requests.length }))}
          {requests.map((request) => {
              const name = request.display_name?.trim() || accountLabel(request.email);
              return (
                <tr key={`request-${request.user_id}`} className="border-b border-slate-100 last:border-0">
                  <td className="py-1">
                    <span role="img" aria-label={t("Wants to join")} title={t("Wants to join")} className="inline-flex size-9 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                      <Icon name="pending" />
                    </span>
                  </td>
                  <td className="break-words py-1 pr-2 text-slate-900">
                    {name}
                    <span className="block text-sm text-slate-500">{t("Wants to join")}{request.invite_created_at ? ` · ${t("via a link created {date}", { date: formatDateTime(request.invite_created_at) })}` : ""}</span>
                  </td>
                  <td className="py-1">
                    <div className="flex justify-end">
                      <IconButton icon="save" disabled={!!working} aria-label={t("Approve {name}", { name })} onClick={() => void act(`request-${request.user_id}`, "approve request", () =>
                        client.rpc("approve_group_join_request", { p_group_id: groupId, p_user_id: request.user_id }))} />
                      <IconButton icon="cancel" tone="danger" disabled={!!working} aria-label={t("Decline {name}", { name })} onClick={() => void act(`request-${request.user_id}`, "decline request", () =>
                        client.rpc("decline_group_join_request", { p_group_id: groupId, p_user_id: request.user_id }))} />
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        )}
        {emailInvites.length > 0 && (
          <tbody>
            {sectionHeading(t("Invited ({count})", { count: emailInvites.length }))}
          {emailInvites.map((pending) => (
              <tr key={pending.email} className="border-b border-slate-100 last:border-0">
                <td className="py-1">
                  <span role="img" aria-label={t("Invited")} title={t("Invited")} className="inline-flex size-9 items-center justify-center rounded-full bg-amber-100 text-amber-700">
                    <Icon name="pending" />
                  </span>
                </td>
                <td className="break-all py-1 pr-2 text-slate-500">{pending.email} · {t(pending.registered ? "waiting for them to accept" : "waiting to sign in")}</td>
                <td className="py-1">
                  <div className="flex justify-end">
                    {!session.access_token.startsWith("demo-") && <IconButton icon="retry" disabled={!!working} aria-label={t("Resend invite to {email}", { email: pending.email })} onClick={() => void sendAndReportInvitation(pending.email, pending.email)} />}
                    <IconButton icon="cancel" tone="danger" disabled={!!working} aria-label={t("Cancel invite for {email}", { email: pending.email })} onClick={() => void act(pending.email, "cancel invite", () =>
                      client.rpc("revoke_group_email_invite", { p_group_id: groupId, p_email: pending.email }))} />
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        )}
      </table>

      {platformAdmin && <AddExistingMember groupId={groupId} onAdded={refresh} />}
      <details className="group border-t border-slate-200 pt-2">
        <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 font-semibold text-slate-900 [&::-webkit-details-marker]:hidden">
          {t("Invite people")}
          <svg aria-hidden viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className="size-5 text-slate-500 transition-transform group-open:rotate-180">
            <path d="m5 7.5 5 5 5-5" />
          </svg>
        </summary>
        <div className="space-y-4 pt-2">
          <form onSubmit={invite} aria-busy={working === "invite"}>
            <div className="flex items-center gap-1">
              <input type="email" required maxLength={320} aria-label={t("Email address")} aria-describedby="invite-email-hint" placeholder={t("Invite by email")} value={email} onChange={(event) => setEmail(event.target.value)} className="block min-h-12 min-w-0 flex-1 rounded border border-slate-300 p-2" />
              <IconButton type="submit" icon="invite" tone="primary" disabled={!!working || !email.trim()} aria-label={t(working === "invite" ? "Inviting…" : "Invite")} />
            </div>
            <p id="invite-email-hint" className="mt-1 text-xs text-slate-500">{t(session.access_token.startsWith("demo-")
              ? "No email is sent. They join when they next sign in with this address."
              : "An invitation email is sent. They join when they sign in with this address.")}</p>
            {feedbackAtForm && <div className="mt-2">{feedback}</div>}
          </form>

          <div className="space-y-2 border-t border-slate-100 pt-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="font-semibold text-slate-900">{t("Invite links")}</h3>
              <IconButton icon="addLink" disabled={!!working || !validLimit} aria-label={t(working === "link" ? "Creating…" : "Create invite link")} onClick={() => void createLink()} />
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <label className="block text-sm font-medium text-slate-700">{t("Join limit")}
                <input type="number" inputMode="numeric" min={1} max={10000} step={1} placeholder={t("No limit")} value={linkLimit}
                  onChange={(event) => setLinkLimit(event.target.value)} aria-invalid={!validLimit}
                  className="mt-1 block h-12 w-full rounded border border-slate-300 p-2 text-base" />
              </label>
              <label className="block text-sm font-medium text-slate-700">{t("Who joins")}
                <select value={linkApproval ? "approval" : "anyone"} onChange={(event) => setLinkApproval(event.target.value === "approval")}
                  className="mt-1 block h-12 w-full rounded border border-slate-300 bg-white p-2 text-base">
                  <option value="anyone">{t("Anyone with the link")}</option>
                  <option value="approval">{t("After admin approval")}</option>
                </select>
              </label>
            </div>
            {links.map((link) => (
              <div key={link.id} className="space-y-2">
                <div className="flex items-center gap-1">
                  <input readOnly aria-label={t("Invite link")} value={inviteUrl(link.token)} onFocus={(event) => event.target.select()} className="block min-h-12 min-w-0 flex-1 rounded border border-slate-300 p-2 font-mono" />
                  <IconButton icon={copied === link.id ? "save" : "copy"} aria-label={t(copied === link.id ? "Copied" : "Copy link")} onClick={() => void copy(link)} />
                  <IconButton icon="share" aria-label={t("Share link")} onClick={() => void share(link)} />
                  <IconButton icon="remove" tone="danger" disabled={!!working} aria-label={t("Revoke link")} onClick={() => {
                    if (!window.confirm(t("Revoke this invite link? People who have not joined yet can no longer use it."))) return;
                    void act(link.id, "revoke link", () => client.rpc("revoke_group_invite", { p_invite_id: link.id }));
                  }} />
                </div>
                {link.expires_at && <p className="text-xs text-slate-500">{t("Works until {date}.", { date: formatDateTime(link.expires_at) })}</p>}
                {(link.use_count !== undefined || link.requires_approval) && <p className="text-xs text-slate-500">
                  {link.max_uses ? t("{used} of {max} used", { used: link.use_count ?? 0, max: link.max_uses })
                    : t(link.use_count === 1 ? "Used 1 time" : "Used {count} times", { count: link.use_count ?? 0 })}
                  {link.requires_approval && ` · ${t("Admin approval required")}`}
                </p>}
                <details>
                  <summary className="min-h-12 cursor-pointer py-3 font-medium text-indigo-700">{t("Show QR code")}</summary>
                  <div className="space-y-2">
                    <QRCodeSVG value={inviteUrl(link.token)} size={256} level="M" marginSize={4} role="img" aria-label={t("QR code for invite link")} className="h-auto max-w-full" />
                    <p className="text-sm text-slate-600">{t("Scan this QR code with your phone to open the invite link. Sign in to join the group.")}</p>
                  </div>
                </details>
              </div>
            ))}
            <p className="text-xs text-slate-500">{t("Anyone who opens a link can join as a member, or create an account with a username first. Links work for 7 days.")}</p>
          </div>
        </div>
      </details>
      {!feedbackAtForm && feedback}
    </Card>
  );
}

type PlatformGroup = {
  id: string; name: string; member_count: number; admin_count: number; my_role: string | null;
  created_at?: string; creator_name?: string | null; creator_email?: string | null;
  competition_count?: number; competition_status_counts?: Record<string, number>;
  /** From migration 51. */
  default_locale?: string | null;
};

const competitionStates = ["draft", "submission", "voting", "review_pending", "results_published"];
/** Open for entries or voting, as on the members' group list. */
const activeCompetitions = (group: PlatformGroup) =>
  (group.competition_status_counts?.submission ?? 0) + (group.competition_status_counts?.voting ?? 0);

/** Every group, for platform admins configured by the deployment. */
export function PlatformGroups() {
  const { t, formatDateTime } = useLocale();
  const shortDate = useShortDate();
  const [expanded, setExpanded] = useState<string | null>(null);
  const { client } = useAuth();
  const router = useRouter();
  const [groups, setGroups] = useState<PlatformGroup[] | null>(null);
  const [error, setError] = useState("");
  const [working, setWorking] = useState("");
  // Verified by the provider; also false while viewing as a member.
  const platformAdmin = usePlatformAdminStatus() === "authorized";

  useEffect(() => {
    let active = true;
    if (!platformAdmin) return;
    void (async () => {
      try {
        const { data, error: listError } = await client.rpc("get_platform_groups");
        if (!active) return;
        if (listError) setError(t("Unable to load all groups: {error}", { error: t(listError.message) }));
        else setGroups((data || []) as PlatformGroup[]);
      } catch {
        // The list is unavailable: show nothing.
      }
    })();
    return () => { active = false; };
  }, [client, t, platformAdmin]);

  async function manage(group: PlatformGroup) {
    if (working || !window.confirm(t("Become a group admin of “{group}”? Its members will see you in the member list.", { group: group.name }))) return;
    setWorking(group.id);
    setError("");
    try {
      const { error: joinError } = await client.rpc("platform_admin_join_group", { p_group_id: group.id });
      if (joinError) throw joinError;
      router.push(`/group/${encodeURIComponent(group.id)}`);
    } catch (failure) {
      setError(t("Unable to manage group: {error}", { error: t(failureMessage(failure)) }));
      setWorking("");
    }
  }

  if (!groups && !error) return null;
  return (
    <Card title={t("All groups (platform admin)")}>
      {error && <p role="alert">{error}</p>}
      {groups && (groups.length ? (
        <table aria-label={t("All groups (platform admin)")} className="platform-table w-full table-fixed text-left text-sm">
          {/* Fixed column widths. Under 380 px Created stays in place as an invisible zero-width column, so the other cells keep their columns and an open details row (which spans all four) gives it no space. */}
          <colgroup>
            <col />
            <col className="w-12 sm:w-24" />
            <col className="w-12 sm:w-24" />
            <col className="w-22 max-[379px]:w-0 sm:w-24" />
          </colgroup>
          <thead className="text-xs text-slate-500">
            <tr className="border-b border-slate-200">
              <th scope="col" className="pb-2 font-medium">{t("Group name")}</th>
              <th scope="col" title={t("Members")} className="pb-2 text-right font-medium sm:w-24">
                <span className="sr-only sm:not-sr-only">{t("Members")}</span>
                <span aria-hidden="true" className="inline-flex sm:hidden"><Icon name="member" className="size-4" /></span>
              </th>
              <th scope="col" title={t("Active competitions")} className="pb-2 text-right font-medium sm:w-24">
                <span className="sr-only sm:not-sr-only">{t("Active")}</span>
                <span aria-hidden="true" className="inline-flex sm:hidden"><Icon name="trophy" className="size-4" /></span>
              </th>
              <th scope="col" className="pb-2 pl-3 whitespace-nowrap font-medium overflow-hidden max-[379px]:invisible max-[379px]:p-0">{t("Created")}</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((group) => {
              const open = expanded === group.id;
              const detailsId = `platform-group-${group.id}`;
              const active = activeCompetitions(group);
              return (
                <Fragment key={group.id}>
                  <tr className={summaryRowClass(open)}>
                    <td className="py-0.5 pr-2">
                      <DisclosureName open={open} controls={detailsId} onToggle={() => setExpanded(open ? null : group.id)}>
                        {group.name}
                      </DisclosureName>
                    </td>
                    <td className="text-right tabular-nums text-slate-600">{group.member_count}</td>
                    <td className="text-right tabular-nums">
                      {active > 0 ? (
                        <span className="inline-flex items-center gap-1.5 font-semibold text-emerald-700">
                          <span aria-hidden="true" className="presence-online inline-block size-2 rounded-full bg-emerald-600" />
                          {active}
                        </span>
                      ) : <span className="text-slate-500">0</span>}
                    </td>
                    <td className="whitespace-nowrap pl-3 tabular-nums text-slate-600 overflow-hidden max-[379px]:invisible max-[379px]:p-0">
                      {group.created_at && <time dateTime={group.created_at} title={formatDateTime(group.created_at)}>{shortDate(group.created_at)}</time>}
                    </td>
                  </tr>
                  <tr id={detailsId} hidden={!open} className={detailsRowClass}>
                    <td colSpan={4} className="px-2 pb-3">
                      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
                        <dt className="font-medium">{t("Group name")}</dt>
                        <dd className="break-words">{group.name}</dd>
                        <dt className="font-medium">{t("Members")}</dt>
                        <dd>
                          {t(group.member_count === 1 ? "{count} member" : "{count} members", { count: group.member_count })} · {t(group.admin_count === 1 ? "{count} admin" : "{count} admins", { count: group.admin_count })}
                          {group.my_role && <span className="block">{t(group.my_role === "admin" ? "You are an admin" : "You are a member")}</span>}
                        </dd>
                        {(group.creator_name || group.creator_email) && <>
                          <dt className="font-medium">{t("Created by")}</dt>
                          <dd className="break-words">
                            {group.creator_name || accountLabel(group.creator_email)}
                            {group.creator_name && group.creator_email && <span className="block">{accountLabel(group.creator_email)}</span>}
                          </dd>
                        </>}
                        {group.created_at && <>
                          <dt className="font-medium">{t("Created")}</dt>
                          <dd><time dateTime={group.created_at}>{formatDateTime(group.created_at)}</time></dd>
                        </>}
                        {group.default_locale && <>
                          <dt className="font-medium">{t("Group language")}</dt>
                          <dd>{t(group.default_locale === "en" ? "English" : "Finnish")}</dd>
                        </>}
                        {group.competition_count !== undefined && <>
                          <dt className="font-medium">{t("Competitions")}</dt>
                          <dd>
                            {t(group.competition_count === 1 ? "{count} competition" : "{count} competitions", { count: group.competition_count })}
                            <ul aria-label={t("Competition states")} className="mt-1 flex flex-wrap gap-1">
                              {competitionStates.filter((state) => (group.competition_status_counts?.[state] ?? 0) > 0).map((state) => (
                                <li key={state} className="rounded bg-slate-100 px-2 py-1 text-xs">
                                  {t(statusLabel(state))}: {group.competition_status_counts?.[state]}
                                </li>
                              ))}
                            </ul>
                          </dd>
                        </>}
                      </dl>
                      <div className="mt-2 flex flex-wrap gap-1">
                        {group.my_role === "admin" ? (
                          <IconLink icon="chevronRight" href={`/group/${encodeURIComponent(group.id)}`} aria-label={t("Open {group}", { group: group.name })} />
                        ) : (
                          <IconButton icon="manage" disabled={!!working} aria-label={t("Manage {group} as admin", { group: group.name })} title={working === group.id ? t("Joining…") : undefined} onClick={() => void manage(group)} />
                        )}
                      </div>
                    </td>
                  </tr>
                </Fragment>
              );
            })}
          </tbody>
        </table>
      ) : <p>{t("No groups exist yet.")}</p>)}
    </Card>
  );
}

export type CompetitionRoleName = "participant" | "audience";

const roleCopy: Record<CompetitionRoleName, { join: string; summary: string }> = {
  participant: { join: "Join as participant", summary: "Submit your own entry. Participants do not vote." },
  audience: { join: "Join as audience", summary: "Vote on the entries. The audience does not submit entries." },
};

/** Roles this member can still switch to; none once fixed. */
function availableRoles(status: string, role: CompetitionRoleName | null, hasEntry: boolean): CompetitionRoleName[] {
  const beforeVoting = status === "draft" || status === "submission";
  return role
    ? (beforeVoting && !(role === "participant" && hasEntry) ? [role === "participant" ? "audience" : "participant"] : [])
    : beforeVoting ? ["participant", "audience"] : status === "voting" ? ["audience"] : [];
}

/**
 * What a role means, and why it can no longer change: the help text that the
 * competition page keeps behind its "Instructions and details" disclosure.
 */
export function competitionRoleHelp({ status, role, hasEntry, allowParticipantVoting = false }: {
  status: string;
  role: CompetitionRoleName;
  hasEntry: boolean;
  allowParticipantVoting?: boolean;
}) {
  const beforeVoting = status === "draft" || status === "submission";
  const summary = role === "participant" && allowParticipantVoting
    ? "Submit your own entry and vote on other entries. You cannot vote on your own entry."
    : roleCopy[role].summary;
  const fixedReason = !availableRoles(status, role, hasEntry).length
    ? (!beforeVoting ? "Roles are fixed once voting starts." : hasEntry ? "You have submitted an entry, so you stay a participant." : null)
    : null;
  return { summary, fixedReason };
}

/** Lets a member choose, or change while allowed, how they take part. */
export function CompetitionRole({
  competitionId,
  status,
  role,
  hasEntry,
  allowParticipantVoting = false,
  inline = false,
  onChanged,
}: {
  competitionId: string;
  status: string;
  role: CompetitionRoleName | null;
  hasEntry: boolean;
  allowParticipantVoting?: boolean;
  /**
   * Inside the competition's own card: a chosen role takes one short row, not
   * a card. Its help text is left to the page (see competitionRoleHelp).
   */
  inline?: boolean;
  onChanged: () => void;
}) {
  const { t } = useLocale();
  const { client } = useAuth();
  const headingId = useId();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState("");
  const summary = (next: CompetitionRoleName) => competitionRoleHelp({ status, role: next, hasEntry, allowParticipantVoting }).summary;
  const available = availableRoles(status, role, hasEntry);

  async function choose(next: CompetitionRoleName) {
    if (working) return;
    setWorking(true);
    setError("");
    try {
      const { error: joinError } = await client.rpc("join_competition", { p_competition_id: competitionId, p_role: next });
      if (joinError) throw joinError;
      onChanged();
    } catch (failure) {
      setError(t("Unable to join: {error}", { error: t(failureMessage(failure)) }));
    } finally {
      setWorking(false);
    }
  }

  const fixedReason = role ? competitionRoleHelp({ status, role, hasEntry, allowParticipantVoting }).fixedReason : null;
  const roleStyle = (name: CompetitionRoleName) => name === "participant" ? "bg-indigo-50 text-indigo-700" : "bg-amber-50 text-amber-700";

  if (inline && role) {
    return (
      <section aria-labelledby={headingId}>
        <h3 id={headingId} className="sr-only">{t("How you take part")}</h3>
        <div className="flex min-h-11 items-center gap-2">
          <span aria-hidden className={`flex size-8 shrink-0 items-center justify-center rounded-full ${roleStyle(role)}`}><Icon name={role} className="size-4" /></span>
          <p className="min-w-0 flex-1 text-sm font-medium text-slate-700">{t(role === "participant" ? "You are taking part as a participant." : "You are taking part as audience.")}</p>
          {available.map((next) => (
            <IconButton key={next} icon="swap" disabled={working} aria-label={t(next === "participant" ? "Switch to participant" : "Switch to audience")} onClick={() => void choose(next)} />
          ))}
        </div>
        {error && <p role="alert">{error}</p>}
      </section>
    );
  }

  return (
    <Card id="take-part" title={t(role ? "How you take part" : "Take part")}>
      {role ? (
        <div className="flex items-center gap-3">
          <span aria-hidden className={`flex size-10 shrink-0 items-center justify-center rounded-full ${roleStyle(role)}`}><Icon name={role} /></span>
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-slate-900">{t(role === "participant" ? "You are taking part as a participant." : "You are taking part as audience.")}</p>
            <p className="text-sm">{t(summary(role))}</p>
            {/* A role that can no longer change is explained, not offered as a dead button. */}
            {fixedReason && <p className="mt-1 text-sm text-slate-500">{t(fixedReason)}</p>}
          </div>
          {available.map((next) => (
            <IconButton key={next} icon="swap" disabled={working} aria-label={t(next === "participant" ? "Switch to participant" : "Switch to audience")} onClick={() => void choose(next)} />
          ))}
        </div>
      ) : available.length ? (
        <div className="grid gap-3 sm:grid-cols-2">
          {available.map((next) => (
            <button
              key={next}
              type="button"
              disabled={working}
              onClick={() => void choose(next)}
              className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 p-3 text-left hover:border-indigo-400 hover:bg-indigo-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-indigo-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span aria-hidden className={`flex size-10 shrink-0 items-center justify-center rounded-full ${roleStyle(next)}`}><Icon name={next} /></span>
              <span className="min-w-0">
                <span className="block font-semibold text-slate-900">{t(roleCopy[next].join)}</span>
                <span className="block text-sm">{t(summary(next))}</span>
              </span>
            </button>
          ))}
        </div>
      ) : (
        <p>{t("This competition is no longer open to new participants or audience.")}</p>
      )}
      {error && <p role="alert">{error}</p>}
    </Card>
  );
}

type FoundAccount = { user_id: string; display_name: string | null; email: string | null; is_member: boolean };

/** Platform admins add an existing account by its exact username or email. */
function AddExistingMember({ groupId, onAdded }: { groupId: string; onAdded: () => void }) {
  const { t } = useLocale();
  const { client } = useAuth();
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<FoundAccount | null | undefined>(undefined);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [added, setAdded] = useState("");

  async function find(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending || !query.trim()) return;
    setPending(true);
    setError("");
    setAdded("");
    try {
      const { data, error: findError } = await client.rpc("find_account_for_group", { p_group_id: groupId, p_query: query.trim() });
      if (findError) throw findError;
      setFound(((data || []) as FoundAccount[])[0] ?? null);
    } catch (failure) {
      setFound(undefined);
      setError(t("Unable to find the account: {error}", { error: t(failureMessage(failure)) }));
    } finally {
      setPending(false);
    }
  }

  async function add(account: FoundAccount) {
    if (pending) return;
    setPending(true);
    setError("");
    try {
      const { error: addError } = await client.rpc("platform_admin_add_group_member", { p_group_id: groupId, p_user_id: account.user_id });
      if (addError) throw addError;
      setAdded(t("{name} was added to the group.", { name: account.display_name || accountLabel(account.email) }));
      setFound(undefined);
      setQuery("");
      onAdded();
    } catch (failure) {
      setError(t("Unable to add to group: {error}", { error: t(failureMessage(failure)) }));
    } finally {
      setPending(false);
    }
  }

  return (
    <div className="space-y-2 border-t border-slate-200 pt-4">
      <h3 className="font-semibold text-slate-900">{t("Add an existing account")}</h3>
      {/* Phones make submit buttons full width, so the button wraps below the field there. */}
      <form onSubmit={find} aria-busy={pending} className="flex flex-wrap items-center gap-2">
        <input type="text" autoCapitalize="none" spellCheck={false} maxLength={320} aria-label={t("Username or email")}
          aria-describedby="add-existing-hint" placeholder={t("@username or email")} value={query} disabled={pending}
          onChange={(event) => { setQuery(event.target.value); setFound(undefined); setAdded(""); }}
          className="block min-h-12 min-w-0 flex-[1_1_12rem] rounded border border-slate-300 p-2" />
        <Button type="submit" variant="secondary" disabled={pending || !query.trim()}>{t("Find")}</Button>
      </form>
      <p id="add-existing-hint" className="text-xs text-slate-500">{t("Platform admin: enter an exact username or email. They join right away, without an invitation.")}</p>
      {found === null && <p role="status">{t("No account matches exactly.")}</p>}
      {found && (
        <div className="flex items-center gap-2">
          <p className="min-w-0 flex-1 break-words">
            {found.display_name && <span className="block font-semibold text-slate-900">{found.display_name}</span>}
            <span className="block text-sm text-slate-500">{accountLabel(found.email)}</span>
          </p>
          {found.is_member ? <span className="text-sm">{t("Already a member")}</span> : (
            <IconButton icon="invite" tone="primary" disabled={pending}
              aria-label={t("Add {name} to the group", { name: found.display_name || accountLabel(found.email) })}
              onClick={() => void add(found)} />
          )}
        </div>
      )}
      {error && <p role="alert">{error}</p>}
      {added && <p role="status">{added}</p>}
    </div>
  );
}
