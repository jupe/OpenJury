import { removeDeletedCompetitionMedia } from "@/lib/media-cleanup";
import { drainReminderEmails, reminderMailConfiguration } from "@/lib/reminder-email";
import { backendConfiguration, dispatchAuthorized, drainAnnouncementPush, drainCompetitionPush, drainGroupAdminPush, drainMembershipPush, json, pushClient, uuidPattern, vapidConfiguration } from "@/lib/web-push";

export const runtime = "nodejs";

/** Delivers queued competition, membership, group admin and announcement pushes; returns whether none are left. */
async function drainPushes(
  service: ReturnType<typeof pushClient>,
  vapidDetails: NonNullable<ReturnType<typeof vapidConfiguration>>,
  budget: { deadline: number; remaining: number },
) {
  const pending = await service.rpc("pending_competition_push_dispatch");
  if (pending.error) return false;
  let complete = true;
  for (const row of (pending.data || []) as { competition_id: string }[]) {
    if (budget.remaining <= 0 || budget.deadline - Date.now() <= 6_000) { complete = false; break; }
    if (!uuidPattern.test(row.competition_id)) return false;
    // A failed/backed-off competition does not starve other groups.
    const sent = await drainCompetitionPush(service, row.competition_id, vapidDetails, budget);
    complete = sent && complete;
  }
  // Membership news (added to / invited to a group) shares the same budget.
  const membershipSent = await drainMembershipPush(service, vapidDetails, budget);
  const adminsSent = await drainGroupAdminPush(service, vapidDetails, budget);
  const announcementsSent = await drainAnnouncementPush(service, vapidDetails, budget);
  const remaining = await service.rpc("all_competition_push_sent");
  return complete && membershipSent && adminsSent && announcementsSent && !remaining.error && remaining.data === true;
}

export async function POST(request: Request) {
  const authorized = dispatchAuthorized(request);
  if (authorized !== true) return authorized;
  const config = backendConfiguration(true);
  const vapidDetails = vapidConfiguration();
  // Reminder emails need no push keys, so a server with only SMTP dispatches too.
  const mail = reminderMailConfiguration();
  if (!config?.serviceKey || (!vapidDetails && !mail)) return json({ error: "Web push is not configured" }, 503);
  const budget = { deadline: Date.now() + 25_000, remaining: 50 };
  try {
    const service = pushClient(config.url, config.serviceKey, undefined, budget.deadline);
    // The lifecycle RPCs already lock eligible competitions and are service-only.
    for (const rpc of ["process_remote_competition_deadlines", "process_scheduled_competition_publications"]) {
      const result = await service.rpc(rpc);
      if (result.error) return json({ notificationsSent: false });
    }
    const pushed = !vapidDetails || await drainPushes(service, vapidDetails, budget);
    // After the pushes: a reminder to a dead device becomes an email.
    const mailed = !mail || await drainReminderEmails(service, mail, budget.deadline);
    // Last, and apart from the result: it says nothing about notifications.
    await removeDeletedCompetitionMedia(service, budget.deadline);
    return json({ notificationsSent: pushed && mailed });
  } catch {
    return json({ notificationsSent: false });
  }
}
