"use client";

import { useCallback, useEffect, useState } from "react";
import { useAuth } from "@/components/AuthBoundary";
import Button from "@/components/Button";
import { Icon } from "@/components/IconButton";
import { useLocale } from "@/lib/i18n";

type ReminderStatus = {
  phase: string | null;
  push_count: number;
  email_count: number;
  unreachable_count: number;
  next_allowed_at: string | null;
  pending: boolean;
};

const audiences: Record<string, string> = {
  submission: "Reminds members who have not joined, and participants who have not submitted an entry.",
  voting: "Reminds members who have not voted or whose ballot is unfinished.",
};

/**
 * Lets an admin remind the members who still have something to do in the open
 * phase. `version` changes whenever the page reloads its data, so the counts follow.
 */
export default function CompetitionReminders({ competitionId, phase, version, busy }: {
  competitionId: string; phase: string; version: number; busy: boolean;
}) {
  const { client, session } = useAuth();
  const { t, formatDateTime } = useLocale();
  const [status, setStatus] = useState<ReminderStatus | null>(null);
  const [problem, setProblem] = useState("");
  const [sending, setSending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const demo = session.access_token.startsWith("demo-");
  const audience = audiences[phase];

  const call = useCallback(async (body?: object) => {
    const { data, error: sessionError } = await client.auth.getSession();
    if (sessionError || !data.session) throw new Error("Authentication required");
    return fetch(`/api/competitions/${encodeURIComponent(competitionId)}/remind`, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: ["Bearer", data.session.access_token].join(" "),
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body && JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(30_000),
    });
  }, [client, competitionId]);

  useEffect(() => {
    if (demo || !audience) return;
    let active = true;
    void (async () => {
      let next: ReminderStatus | null = null;
      let failure = "Unable to load who can be reminded. Refresh the page to try again.";
      try {
        const response = await call();
        if (response.ok) next = await response.json();
        else if (response.status === 503) failure = "Reminders are not configured";
      } catch {
        // Shown as the failure above.
      }
      if (!active) return;
      setStatus(next);
      setProblem(next ? "" : failure);
    })();
    return () => { active = false; };
  }, [call, demo, audience, version, attempt]);

  if (!audience) return null;

  // The server may already be in another phase than the page: then nothing here applies.
  const current = status?.phase === phase ? status : null;
  const reachable = current ? current.push_count + current.email_count : 0;

  async function send(body: object) {
    setSending(true);
    setError("");
    setMessage("");
    try {
      const response = await call(body);
      const result = await response.json();
      if (!response.ok || result.queued !== true) setError(result.error || "Unable to send reminders. Please try again.");
      else setMessage(result.notificationsSent === true ? "Reminder sent." : "Reminder queued. Some messages are still waiting to be sent.");
    } catch {
      // The reminder may have been queued although the answer was lost; the reloaded status tells.
      setError("No confirmation that the reminder was sent. Check below before trying again.");
    } finally {
      setSending(false);
      setAttempt((value) => value + 1);
    }
  }

  function remind() {
    if (!current || !window.confirm(t("Send a reminder? Push: {push}, email: {email}, not reachable: {none}.", {
      push: current.push_count, email: current.email_count, none: current.unreachable_count,
    }))) return;
    void send({ phase });
  }

  return (
    <section aria-label={t("Reminder")} className="space-y-3 rounded-xl border border-slate-200 p-3">
      <h3 className="font-semibold">{t("Reminder")}</h3>
      <p className="text-sm">{t(audience)} {t("Those with notifications on get a push, others an email.")}</p>
      {error && <p role="alert" className="text-sm">{t(error)}</p>}
      {message && <p role="status" className="text-sm">{t(message)}</p>}
      {demo ? <p className="text-sm text-slate-600">{t("Reminders are unavailable in the demo.")}</p>
        : problem ? <p className="text-sm text-slate-600">{t(problem)}</p>
          : status && !status.phase ? <p className="text-sm text-slate-600">{t("The deadline has passed, so reminders can no longer be sent.")}</p>
            : current && (
              <>
                <p className="text-sm tabular-nums">
                  {reachable + current.unreachable_count === 0 ? t("Everyone else has already done their part.")
                    : t("Push: {push} · Email: {email} · Not reachable: {none}", {
                      push: current.push_count, email: current.email_count, none: current.unreachable_count,
                    })}
                </p>
                {current.next_allowed_at && (
                  <p className="text-sm text-slate-600">
                    {t("One reminder a day. The next one can be sent {date}.", { date: formatDateTime(current.next_allowed_at) })}
                  </p>
                )}
              </>
            )}
      <div className="flex flex-wrap gap-2">
        <Button variant="secondary" className="gap-2" onClick={remind}
          disabled={demo || busy || sending || !reachable || !!current?.next_allowed_at}>
          {sending && <Icon name="pending" className="size-5 shrink-0" />}
          <span>{t(sending ? "Sending…" : "Send reminder")}</span>
        </Button>
        {current?.pending && !sending && (
          <Button variant="secondary" className="gap-2" disabled={busy} onClick={() => void send({ retry: true })}>
            <Icon name="retry" className="size-5 shrink-0" />
            <span>{t("Send waiting reminders")}</span>
          </Button>
        )}
      </div>
    </section>
  );
}
