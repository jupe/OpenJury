import { backendConfiguration, dispatchAuthorized, drainAnnouncementPush, drainCompetitionPush, drainMembershipPush, json, pushClient, uuidPattern, vapidConfiguration } from "@/lib/web-push";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const authorized = dispatchAuthorized(request);
  if (authorized !== true) return authorized;
  const config = backendConfiguration(true);
  const vapidDetails = vapidConfiguration();
  if (!config?.serviceKey || !vapidDetails) return json({ error: "Web push is not configured" }, 503);
  const budget = { deadline: Date.now() + 25_000, remaining: 50 };
  try {
    const service = pushClient(config.url, config.serviceKey, undefined, budget.deadline);
    // The lifecycle RPCs already lock eligible competitions and are service-only.
    for (const rpc of ["process_remote_competition_deadlines", "process_scheduled_competition_publications"]) {
      const result = await service.rpc(rpc);
      if (result.error) return json({ notificationsSent: false });
    }
    const pending = await service.rpc("pending_competition_push_dispatch");
    if (pending.error) return json({ notificationsSent: false });
    let complete = true;
    for (const row of (pending.data || []) as { competition_id: string }[]) {
      if (budget.remaining <= 0 || budget.deadline - Date.now() <= 6_000) { complete = false; break; }
      if (!uuidPattern.test(row.competition_id)) return json({ notificationsSent: false });
      // A failed/backed-off competition does not starve other groups.
      const sent = await drainCompetitionPush(service, row.competition_id, vapidDetails, budget);
      complete = sent && complete;
    }
    // Membership news (added to / invited to a group) shares the same budget.
    const membershipSent = await drainMembershipPush(service, vapidDetails, budget);
    const announcementsSent = await drainAnnouncementPush(service, vapidDetails, budget);
    const remaining = await service.rpc("all_competition_push_sent");
    return json({ notificationsSent: complete && membershipSent && announcementsSent && !remaining.error && remaining.data === true });
  } catch {
    return json({ notificationsSent: false });
  }
}
