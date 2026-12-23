"use client";

import EmptyState from "@/components/EmptyState";
import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/AuthBoundary";
import Button from "@/components/Button";
import Card from "@/components/Card";
import { CompetitionCard, pendingAction, useNow, type CardCompetition, type CompetitionAction, type Progress } from "@/components/CompetitionCard";
import { useMemberView } from "@/components/PlatformAdmin";
import { effectiveGroupRole } from "@/lib/view-mode";
import { useRealtimeUpdates } from "@/lib/useRealtimeUpdates";
import { useLocale } from "@/lib/i18n";
import type { MyResult } from "@/lib/placing";

type ListedCompetition = CardCompetition & {
  group_id: string;
  groups: { id: string; name: string } | { id: string; name: string }[] | null;
};

type MyProgress = Progress & { finished_at: string | null };

/** Results published within this many days are listed; older ones are history. */
export const RECENT_DAYS = 14;
const DAY = 86_400_000;
const OPEN = new Set(["submission", "voting"]);

/** When a finished competition's results came out, as best known (publication clears results_publish_at). */
function finishedAt(competition: ListedCompetition, progress?: MyProgress) {
  const date = progress?.finished_at ?? competition.voting_deadline ?? competition.submission_deadline;
  return date ? Date.parse(date) : Number.NaN;
}

function deadlineOf(competition: ListedCompetition) {
  const date = competition.status === "submission" ? competition.submission_deadline : competition.voting_deadline;
  return (date && Date.parse(date)) || Number.MAX_SAFE_INTEGER;
}

/**
 * Every competition in every group the user belongs to, by what it needs:
 * the user's own next steps first, then the rest that are open, then (for
 * group admins) what is still being prepared, then recent results.
 */
export function CompetitionsOverview() {
  const { t } = useLocale();
  const { client, session } = useAuth();
  const now = useNow();
  const [competitions, setCompetitions] = useState<ListedCompetition[] | null>(null);
  // The user's real role per group; member view is applied when rendering.
  const [groupRoles, setGroupRoles] = useState<Map<string, string>>(new Map());
  const memberView = useMemberView();
  const [actions, setActions] = useState<Map<string, CompetitionAction>>(new Map());
  const [actionsFailed, setActionsFailed] = useState(false);
  const [progress, setProgress] = useState<Map<string, MyProgress>>(new Map());
  const [myResults, setMyResults] = useState<Map<string, MyResult>>(new Map());
  const [error, setError] = useState("");
  const [showHistory, setShowHistory] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const refresh = useCallback(() => setAttempt((value) => value + 1), []);

  // Every group the user belongs to, also those without competitions yet:
  // competition, entry and vote changes arrive on group topics.
  useRealtimeUpdates(client, session.user.id, [...groupRoles.keys()], refresh);

  useEffect(() => {
    const controller = new AbortController();
    let current = true;
    void (async () => {
      try {
        // Optional: without them the page still lists every competition.
        const optional = (name: string) =>
          client.rpc(name).abortSignal(controller.signal).then((result) => result, () => ({ data: null, error: null }));
        const [listed, roles, todo, totals, places] = await Promise.all([
          client.from("competitions")
            .select("id,name,status,topic,submission_type,group_id,submission_deadline,voting_deadline,groups(id,name),competition_participants(role)")
            // A stable order with open competitions first (voting, submission,
            // then the rest); the page sorts each section itself.
            .order("status", { ascending: false })
            .order("id")
            .abortSignal(controller.signal),
          client.from("group_members").select("group_id,role").eq("user_id", session.user.id).abortSignal(controller.signal),
          optional("get_my_competition_actions"),
          optional("get_my_competition_progress"),
          optional("get_my_competition_results"),
        ]);
        if (!current) return;
        if (listed.error) {
          setError(t("Unable to load competitions: {error}", { error: t(listed.error.message) }));
          return;
        }
        // Roles decide what is shown to admins; without them the sections would mislead.
        if (roles.error) {
          setError(t("Unable to check group access: {error}", { error: t(roles.error.message) }));
          return;
        }
        setError("");
        setCompetitions(listed.data as ListedCompetition[]);
        setGroupRoles(new Map((roles.data as { group_id: string; role: string }[])
          .map((membership) => [membership.group_id, membership.role])));
        setActionsFailed(!!todo.error || !Array.isArray(todo.data));
        setActions(new Map(!todo.error && Array.isArray(todo.data)
          ? (todo.data as { competition_id: string; action: CompetitionAction }[]).map((item) => [item.competition_id, item.action])
          : []));
        setProgress(new Map(!totals.error && Array.isArray(totals.data)
          ? (totals.data as MyProgress[]).map((row) => [row.competition_id, row]) : []));
        setMyResults(new Map(!places.error && Array.isArray(places.data)
          ? (places.data as MyResult[]).map((row) => [row.competition_id, row]) : []));
      } catch {
        if (current) setError(t("Unable to load competitions. Please try again."));
      }
    })();
    return () => { current = false; controller.abort(); };
  }, [client, session.user.id, attempt, t]);

  if (error) {
    return (
      <Card title={t("Competitions unavailable")}>
        <p role="alert">{error}</p>
        <Button onClick={refresh}>{t("Retry competitions")}</Button>
      </Card>
    );
  }
  if (!competitions) return <p role="status">{t("Loading competitions…")}</p>;

  const adminGroups = new Set([...groupRoles].filter(([, role]) => effectiveGroupRole(role, memberView) === "admin").map(([group]) => group));
  const isAdmin = (competition: ListedCompetition) => adminGroups.has(competition.group_id);
  const open = competitions.filter((competition) => OPEN.has(competition.status)).sort((a, b) => deadlineOf(a) - deadlineOf(b));
  const waiting = open.filter((competition) => pendingAction(competition, actions, now));
  const openNow = [
    ...open.filter((competition) => !pendingAction(competition, actions, now)),
    // Members follow a competition in review until its results come out.
    ...competitions.filter((competition) => competition.status === "review_pending" && !isAdmin(competition)),
  ];
  const preparing = competitions.filter((competition) =>
    (competition.status === "draft" || competition.status === "review_pending") && isAdmin(competition));
  const finished = competitions.filter((competition) => competition.status === "results_published")
    .sort((a, b) => (finishedAt(b, progress.get(b.id)) || 0) - (finishedAt(a, progress.get(a.id)) || 0));
  const recent = finished.filter((competition) => now - finishedAt(competition, progress.get(competition.id)) <= RECENT_DAYS * DAY);
  const history = finished.filter((competition) => !recent.includes(competition));

  const list = (items: ListedCompetition[], withActions = false) => (
    <ul className="space-y-3">
      {items.map((competition) => {
        const group = [competition.groups].flat()[0];
        return (
          <CompetitionCard key={competition.id} competition={competition} progress={progress.get(competition.id)} now={now} myResult={myResults.get(competition.id)}
            group={group ? { id: group.id, name: group.name } : null}
            action={withActions ? pendingAction(competition, actions, now) : undefined} />
        );
      })}
    </ul>
  );

  return (
    <>
      {actionsFailed && open.length > 0 && <p role="status">{t("Your next steps could not be loaded. Open a competition to see what it needs.")}</p>}
      {waiting.length > 0 && <Card title={t("Waiting for you")}>{list(waiting, true)}</Card>}
      <Card title={t("Open now")}>
        {openNow.length ? list(openNow) : (
          <EmptyState icon="trophy" tint="code">
            <p>{t(waiting.length ? "Nothing else is open right now." : "No competitions are open right now.")}</p>
          </EmptyState>
        )}
      </Card>
      {preparing.length > 0 && <Card title={t("Being prepared")}>{list(preparing)}</Card>}
      {adminGroups.size > 0 && (
        <p className="text-sm text-slate-600">
          {t("Create new competitions from the group page.")}{" "}
          <Link href="/dashboard" className="font-semibold underline">{t("Go to your groups")}</Link>
        </p>
      )}
      <Card title={t("Finished")}>
        {recent.length ? list(recent) : (
          <EmptyState icon="ribbon" tint="baking">
            <p>{t("No results were published in the last {days} days.", { days: RECENT_DAYS })}</p>
          </EmptyState>
        )}
        {history.length > 0 && (showHistory ? (
          <section aria-label={t("History")} className="space-y-3 border-t border-slate-200 pt-4">
            <h3 className="font-semibold text-slate-900">{t("History")}</h3>
            {list(history)}
          </section>
        ) : (
          <Button variant="secondary" onClick={() => setShowHistory(true)}>
            {t("Show history ({count})", { count: history.length })}
          </Button>
        ))}
      </Card>
    </>
  );
}
