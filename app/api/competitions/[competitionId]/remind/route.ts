import { drainReminderEmails, reminderMailConfiguration } from "@/lib/reminder-email";
import { backendConfiguration, bearer, boundedBody, drainCompetitionPush, json, pushClient, uuidPattern, vapidConfiguration } from "@/lib/web-push";

export const runtime = "nodejs";

type Context = { params: Promise<{ competitionId: string }> };

const failures: Record<string, [number, string]> = {
  "42501": [403, "Competition administrator access required"],
  "54000": [429, "A reminder was already sent within the last 24 hours."],
  "55000": [409, "The competition's phase has changed. Check the recipients and try again."],
  "22023": [409, "Nobody can be reminded right now."],
};

function failure(code: string) {
  const [status, error] = failures[code] ?? [502, "Unable to send reminders. Please try again."];
  return json({ error }, status);
}

/** The signed-in caller and the channels this server can deliver on, or the refusal. */
async function open(request: Request, { params }: Context, deadline: number) {
  const token = bearer(request);
  if (!token) return json({ error: "Authentication required" }, 401);
  const { competitionId } = await params;
  if (!uuidPattern.test(competitionId)) return json({ error: "Invalid competition ID" }, 400);
  const config = backendConfiguration(true);
  const vapid = vapidConfiguration();
  const mail = reminderMailConfiguration();
  if (!config?.serviceKey || (!vapid && !mail)) return json({ error: "Reminders are not configured" }, 503);
  const client = pushClient(config.url, config.anonKey, token, deadline);
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) return json({ error: "Authentication required" }, 401);
  const { url, serviceKey } = config;
  return {
    competitionId, client,
    channels: { p_push: !!vapid, p_email: !!mail },
    // Pushes first: a dead device adds its owner to the emails.
    async deliver() {
      try {
        const service = pushClient(url, serviceKey, undefined, deadline);
        const pushed = !vapid || await drainCompetitionPush(service, competitionId, vapid, { deadline, remaining: 50 });
        const mailed = !mail || await drainReminderEmails(service, mail, deadline, competitionId);
        return pushed && mailed;
      } catch {
        return false;
      }
    },
  };
}

/** Whom a reminder would reach now, and when the next one is allowed. */
export async function GET(request: Request, context: Context) {
  try {
    const caller = await open(request, context, Date.now() + 10_000);
    if (caller instanceof Response) return caller;
    const { data, error } = await caller.client.rpc("get_competition_reminder_status", {
      p_competition_id: caller.competitionId, ...caller.channels,
    });
    return error || !data?.[0] ? failure(error?.code ?? "") : json(data[0]);
  } catch {
    return failure("");
  }
}

/** `{phase}` sends a reminder of that phase; `{retry: true}` only delivers what is still queued. */
export async function POST(request: Request, context: Context) {
  try {
    const caller = await open(request, context, Date.now() + 25_000);
    if (caller instanceof Response) return caller;
    let body: { phase?: unknown; retry?: unknown } | null;
    try {
      body = await boundedBody(request) as typeof body;
    } catch {
      return json({ error: "Invalid request" }, 400);
    }
    if (body?.retry === true) {
      const { error } = await caller.client.rpc("authorize_competition_push", { p_competition_id: caller.competitionId });
      if (error) return failure(error.code);
    } else {
      if (body?.phase !== "submission" && body?.phase !== "voting") return json({ error: "Invalid request" }, 400);
      const { error } = await caller.client.rpc("queue_competition_reminder", {
        p_competition_id: caller.competitionId, p_phase: body.phase, ...caller.channels,
      });
      if (error) return failure(error.code);
    }
    return json({ queued: true, notificationsSent: await caller.deliver() });
  } catch {
    return failure("");
  }
}
