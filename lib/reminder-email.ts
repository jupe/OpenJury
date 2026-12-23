import { emailLocale, reminderEmail } from "@/lib/email-text";
import { describeMailError, mailConfiguration, mailer, sendMail, type MailConfig, type MailTransport } from "@/lib/mailer";
import { timers } from "@/lib/timers";
import type { pushClient } from "@/lib/web-push";

/*
 * Reminder emails for members without a push subscription. Server only.
 */

export type ReminderMailConfig = { mail: MailConfig; origin: string };

// Paced like competition start emails, to stay within SMTP providers' sending limits.
const PACE = 600;

/** The SMTP settings and the app's origin for links, or null when email cannot be sent. */
export function reminderMailConfiguration(): ReminderMailConfig | null {
  const mail = mailConfiguration();
  if ("error" in mail) return null;
  try {
    const url = new URL(process.env.APP_URL || "");
    if (url.username || url.password || url.search || url.hash || url.pathname !== "/") return null;
    if (url.protocol !== "https:" && !(url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname))) return null;
    return { mail, origin: url.origin };
  } catch {
    return null;
  }
}

/** The mail server refused this recipient for good, so trying again is pointless. */
function refused(error: unknown) {
  const { code, responseCode } = error as { code?: string; responseCode?: number };
  return code === "EENVELOPE" && (responseCode ?? 0) >= 500;
}

/**
 * Sends queued reminder emails, of one competition or of all, until the queue
 * or the time runs out. Returns whether none are left. The claim rechecks each
 * recipient just before sending. If the server accepted a message but its reply
 * was lost, the retry may deliver it twice.
 */
export async function drainReminderEmails(
  service: ReturnType<typeof pushClient>, config: ReminderMailConfig, deadline: number, competitionId?: string,
) {
  const target = competitionId ? { p_competition_id: competitionId } : {};
  let transport: MailTransport | null = null;
  let nextSendAt = 0;
  try {
    while (true) {
      const wait = Math.max(0, nextSendAt - Date.now());
      if (deadline - Date.now() < wait + 2_000) break;
      if (wait) await timers.sleep(wait);
      const claim = await service.rpc("claim_competition_reminder_email", target);
      if (claim.error) return false;
      const row = claim.data?.[0] as {
        id: string; claim_token: string; email: string; competition_id: string;
        competition_name: string; group_name: string; locale: string; phase: string;
      } | undefined;
      if (!row) break;
      let outcome = "retry";
      try {
        nextSendAt = Date.now() + PACE;
        transport ??= mailer.createTransport(config.mail);
        await sendMail(transport, config.mail, {
          from: config.mail.from, to: [row.email],
          ...reminderEmail(emailLocale(row.locale), row.phase, {
            competition: row.competition_name, group: row.group_name,
            link: `${config.origin}/competition/${row.competition_id}`,
          }),
        });
        outcome = "sent";
      } catch (error) {
        if (refused(error)) outcome = "failed";
        // The recipient's address is never logged.
        const { code, responseCode } = describeMailError(error, row.email);
        console.error(JSON.stringify({ scope: "competition-reminder", event: "smtp-failed", outcome, code, responseCode }));
      }
      const ack = await service.rpc("finish_competition_reminder_email", {
        p_id: row.id, p_claim_token: row.claim_token, p_outcome: outcome,
      });
      if (ack.error || ack.data !== true || outcome === "retry") return false;
    }
    const complete = await service.rpc("competition_reminder_emails_sent", target);
    return !complete.error && complete.data === true;
  } finally {
    transport?.close();
  }
}
