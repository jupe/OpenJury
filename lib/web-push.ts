import { createECDH, createHash, ECDH, timingSafeEqual } from "node:crypto";
import { generateVAPIDKeys, sendNotification } from "web-push";
import { createClient } from "@supabase/supabase-js";

/**
 * The web-push calls the app uses. web-push 4 is an ES module with named
 * exports only, so this plain object is what tests replace sendNotification on.
 */
export const pushSender = { sendNotification, generateVAPIDKeys };
export const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type PushSubscription = { endpoint: string; keys: { p256dh: string; auth: string } };

export function json(body: object, status = 200) {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export function bearer(request: Request) {
  const parts = (request.headers.get("authorization") || "").split(/\s+/);
  return parts.length === 2 && parts[0].toLowerCase() === "bearer" && parts[1] ? parts[1] : undefined;
}

export function dispatchAuthorized(request: Request): true | Response {
  const secret = process.env.WEB_PUSH_DISPATCH_SECRET;
  if (!secret || secret.length < 32 || /\s/.test(secret)) return json({ error: "Dispatcher is not configured" }, 503);
  const token = bearer(request);
  if (!token || !timingSafeEqual(createHash("sha256").update(token).digest(),
    createHash("sha256").update(secret).digest())) return json({ error: "Authentication required" }, 401);
  return true;
}

function base64url(value: unknown, length: number): value is string {
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]+$/.test(value)) return false;
  const bytes = Buffer.from(value, "base64url");
  return bytes.length === length && bytes.toString("base64url") === value;
}

export function validEndpoint(value: unknown): value is string {
  if (typeof value !== "string" || value.length > 2048 || /[\s\\]/.test(value)) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.port
      && !url.hash && !value.includes("#") && url.href === value
      && (url.hostname === "web.push.apple.com" || url.hostname.endsWith(".push.apple.com")
        || (url.hostname === "fcm.googleapis.com" && !url.search && !value.includes("?")
          && /^\/(?:fcm\/send|wp)\/.+$/.test(url.pathname)))
      && url.pathname.length > 1;
  } catch {
    return false;
  }
}

export function validSubscription(value: unknown): value is PushSubscription {
  if (!value || typeof value !== "object") return false;
  const subscription = value as PushSubscription;
  if (!validEndpoint(subscription.endpoint) || !subscription.keys
    || !base64url(subscription.keys.p256dh, 65) || !base64url(subscription.keys.auth, 16)) return false;
  try {
    const bytes = Buffer.from(subscription.keys.p256dh, "base64url");
    if (bytes[0] !== 4) return false;
    ECDH.convertKey(bytes, "prime256v1", undefined, undefined, "uncompressed");
    return true;
  } catch {
    return false;
  }
}

export function publicKey() {
  const key = process.env.WEB_PUSH_PUBLIC_KEY;
  return key && validSubscription({
    endpoint: "https://web.push.apple.com/check",
    keys: { p256dh: key, auth: Buffer.alloc(16).toString("base64url") },
  }) ? key : null;
}

export function vapidConfiguration() {
  const publicValue = publicKey();
  const privateValue = process.env.WEB_PUSH_PRIVATE_KEY;
  const subject = process.env.WEB_PUSH_SUBJECT;
  if (!publicValue || !base64url(privateValue, 32) || !subject) return null;
  try {
    const contact = new URL(subject);
    if (contact.username || contact.password || contact.hash
      || !["mailto:", "https:"].includes(contact.protocol)
      || (contact.protocol === "mailto:" && !/^[^@\s]+@[^@\s]+$/.test(contact.pathname))) return null;
    const ecdh = createECDH("prime256v1");
    ecdh.setPrivateKey(Buffer.from(privateValue, "base64url"));
    if (ecdh.getPublicKey().toString("base64url") !== publicValue) return null;
    return { subject, publicKey: publicValue, privateKey: privateValue };
  } catch {
    return null;
  }
}

export function backendConfiguration(service = false) {
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !anonKey || /\s/.test(anonKey) || (service && (!serviceKey || /\s/.test(serviceKey)))) return null;
  try {
    const parsed = new URL(url);
    if (!["https:", "http:"].includes(parsed.protocol) || parsed.username || parsed.password
      || parsed.search || parsed.hash) return null;
    return { url, anonKey, serviceKey };
  } catch {
    return null;
  }
}

export function pushClient(url: string, key: string, token?: string, deadline = Date.now() + 25_000) {
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      ...(token ? { headers: { Authorization: ["Bearer", token].join(" ") } } : {}),
      fetch: (input, init) => fetch(input, {
        ...init, signal: AbortSignal.timeout(Math.max(1, Math.min(5_000, deadline - Date.now()))),
      }),
    },
  });
}

export async function boundedBody(request: Request): Promise<unknown> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") || "")) throw new Error("JSON required");
  const reader = request.body?.getReader();
  if (!reader) throw new Error("Body required");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > 4096) throw new Error("Body too large");
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    await reader.cancel();
  }
}

export function notification(competitionId: string, eventId: string, phase: string, locale: string, competitionName?: string, kind = "phase") {
  const messages: Record<string, { en: string; fi: string }> = {
    submission: { en: "Submissions are now open.", fi: "Osallistuminen on nyt avoinna." },
    voting: { en: "Voting is now open.", fi: "Äänestys on nyt avoinna." },
    results_published: { en: "Competition results are now available.", fi: "Kilpailun tulokset ovat nyt saatavilla." },
  };
  if (kind === "reminder") {
    messages.submission = { en: "Reminder: join the competition and submit your entry.", fi: "Muistutus: liity kilpailuun ja lähetä ehdotuksesi." };
    messages.voting = { en: "Reminder: finish scoring the competition entries.", fi: "Muistutus: viimeistele kilpailuehdotusten pisteytys." };
    messages.results_published = { en: "Reminder: view the published competition results.", fi: "Muistutus: katso kilpailun julkaistut tulokset." };
  }
  if (!uuidPattern.test(competitionId) || !uuidPattern.test(eventId) || !messages[phase]) throw new Error("Invalid notification");
  const name = Array.from((competitionName || "").replace(/\s+/g, " ").trim());
  const shortName = name.length > 80 ? `${name.slice(0, 79).join("")}…` : name.join("");
  return {
    title: "OpenJury", body: `${shortName ? `${shortName}: ` : ""}${messages[phase][locale === "fi" ? "fi" : "en"]}`,
    url: `/competition/${competitionId}`, tag: `openjury-${competitionId}-${eventId}`,
  };
}

/** What a newcomer can still join in the group, as claim_membership_push reports it. */
export type OpenCompetitions = { count: number; id?: string | null; name?: string | null; status?: string | null };

function quoted(value: string | null | undefined, fallback: string) {
  const name = Array.from((value || "").replace(/\s+/g, " ").trim());
  return name.length ? `“${name.length > 80 ? `${name.slice(0, 79).join("")}…` : name.join("")}”` : fallback;
}

export function membershipNotification(outboxId: string, groupId: string, kind: string, locale: string, groupName?: string,
  open: OpenCompetitions = { count: 0 }) {
  const language = locale === "fi" ? "fi" : "en";
  const messages: Record<string, { en: string; fi: string }> = {
    added: { en: "You were added to {group}.", fi: "Sinut lisättiin ryhmään {group}." },
    invited: { en: "You were invited to {group}. Open OpenJury to accept or decline.", fi: "Sinut kutsuttiin ryhmään {group}. Hyväksy tai hylkää kutsu OpenJuryssa." },
    competitions_open: { en: "", fi: "" },
  };
  const single = open.count === 1 && !!open.id && uuidPattern.test(open.id) && (open.status === "submission" || open.status === "voting");
  const offers = kind !== "invited" && (single || open.count >= 2);
  if (!uuidPattern.test(outboxId) || !uuidPattern.test(groupId) || !messages[kind]
    || (kind === "competitions_open" && !offers)) throw new Error("Invalid notification");
  const group = quoted(groupName, language === "fi" ? "ryhmä" : "a group");
  const competition = quoted(open.name, language === "fi" ? "Kilpailu" : "A competition");
  // What a newcomer can do now: join the one open competition, or see them all.
  const invitation = !offers ? "" : single
    ? (open.status === "voting"
      ? { en: `Voting is open in ${competition}: join the audience to vote.`, fi: `Kilpailun ${competition} äänestys on käynnissä: liity yleisöön ja äänestä.` }
      : { en: `${competition} in ${group} is open for entries: take part or join the audience.`, fi: `Kilpailu ${competition} ryhmässä ${group} on avoinna: osallistu tai liity yleisöön.` })[language]
    : { en: `${open.count} competitions are open in ${group}: take part.`, fi: `Ryhmässä ${group} on ${open.count} avointa kilpailua: osallistu mukaan.` }[language];
  const body = kind === "competitions_open" ? invitation
    : [messages[kind][language].replace("{group}", group), invitation].filter(Boolean).join(" ");
  return {
    title: "OpenJury",
    body,
    url: invitation ? (single ? `/competition/${open.id}` : "/competitions") : kind === "added" ? `/group/${groupId}` : "/dashboard",
    tag: `openjury-membership-${outboxId}`,
  };
}

/** Delivers queued membership notifications; same lease, revision and pruning rules as competitions. */
export async function drainMembershipPush(
  service: ReturnType<typeof pushClient>,
  vapidDetails: NonNullable<ReturnType<typeof vapidConfiguration>>,
  budget: { deadline: number; remaining: number },
) {
  while (budget.remaining > 0 && budget.deadline - Date.now() > 6_000) {
    budget.remaining--;
    const claim = await service.rpc("claim_membership_push");
    if (claim.error) return false;
    const row = claim.data?.[0] as {
      id: string; claim_token: string; kind: string; locale: string;
      subscription: PushSubscription; group_id: string; group_name?: string;
      open_count?: number; competition_id?: string | null; competition_name?: string | null; competition_status?: string | null;
    } | undefined;
    if (!row) break;
    if (!validSubscription(row.subscription)) {
      const invalid = await service.rpc("finish_membership_push", {
        p_id: row.id, p_claim_token: row.claim_token, p_outcome: "expired",
      });
      if (invalid.error || invalid.data !== true) return false;
      continue;
    }
    const active = await service.rpc("membership_push_claim_active", { p_id: row.id, p_claim_token: row.claim_token });
    if (active.error) return false;
    let outcome = active.data === true ? "retry" : "skipped";
    if (active.data === true) {
      try {
        await pushSender.sendNotification(row.subscription,
          JSON.stringify(membershipNotification(row.id, row.group_id, row.kind, row.locale, row.group_name, {
            count: row.open_count ?? 0, id: row.competition_id, name: row.competition_name, status: row.competition_status,
          })), {
            vapidDetails, TTL: 86_400, urgency: "normal", timeout: Math.min(5_000, budget.deadline - Date.now() - 1_000),
          });
        outcome = "sent";
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) outcome = "expired";
      }
    }
    const ack = await service.rpc("finish_membership_push", {
      p_id: row.id, p_claim_token: row.claim_token, p_outcome: outcome,
    });
    if (ack.error || ack.data !== true || outcome === "retry") return false;
  }
  const complete = await service.rpc("all_membership_push_sent");
  return !complete.error && complete.data === true;
}

export async function drainCompetitionPush(
  service: ReturnType<typeof pushClient>,
  competitionId: string,
  vapidDetails: NonNullable<ReturnType<typeof vapidConfiguration>>,
  budget: { deadline: number; remaining: number },
) {
  while (budget.remaining > 0 && budget.deadline - Date.now() > 6_000) {
    budget.remaining--;
    const claim = await service.rpc("claim_competition_push", { p_competition_id: competitionId });
    if (claim.error) return false;
    const row = claim.data?.[0] as {
      id: string; claim_token: string; event_id: string; phase: string;
      locale: string; subscription: PushSubscription; competition_name?: string; kind?: string;
    } | undefined;
    if (!row) break;
    if (!validSubscription(row.subscription)) {
      const invalid = await service.rpc("finish_competition_push", {
        p_id: row.id, p_claim_token: row.claim_token, p_outcome: "expired",
      });
      if (invalid.error || invalid.data !== true) return false;
      continue;
    }
    const active = await service.rpc("competition_push_claim_active", { p_id: row.id, p_claim_token: row.claim_token });
    if (active.error) return false;
    let outcome = active.data === true ? "retry" : "skipped";
    if (active.data === true) {
      try {
        await pushSender.sendNotification(row.subscription,
          JSON.stringify(notification(competitionId, row.event_id, row.phase, row.locale, row.competition_name, row.kind)), {
            vapidDetails, TTL: 3600, urgency: "normal", timeout: Math.min(5_000, budget.deadline - Date.now() - 1_000),
          });
        outcome = "sent";
      } catch (error) {
        const status = (error as { statusCode?: number }).statusCode;
        if (status === 404 || status === 410) outcome = "expired";
      }
    }
    const ack = await service.rpc("finish_competition_push", {
      p_id: row.id, p_claim_token: row.claim_token, p_outcome: outcome,
    });
    if (ack.error || ack.data !== true || outcome === "retry") return false;
  }
  const complete = await service.rpc("competition_push_sent", { p_competition_id: competitionId });
  return !complete.error && complete.data === true;
}

/** App-wide announcements use the same leased delivery and revision checks. */
export async function drainAnnouncementPush(
  service: ReturnType<typeof pushClient>,
  vapidDetails: NonNullable<ReturnType<typeof vapidConfiguration>>,
  budget: { deadline: number; remaining: number },
) {
  while (budget.remaining > 0 && budget.deadline - Date.now() > 6_000) {
    budget.remaining--;
    const claim = await service.rpc("claim_announcement_push");
    if (claim.error) return false;
    const row = claim.data?.[0] as {
      id: string; claim_token: string; announcement_id: string; title: string; locale: string; subscription: PushSubscription;
    } | undefined;
    if (!row) break;
    let outcome = "expired";
    if (validSubscription(row.subscription)) {
      const active = await service.rpc("announcement_push_claim_active", { p_id: row.id, p_claim_token: row.claim_token });
      if (active.error) return false;
      outcome = active.data === true ? "retry" : "skipped";
      if (active.data === true) {
        try {
          await pushSender.sendNotification(row.subscription, JSON.stringify({
            title: "OpenJury",
            body: `${row.locale === "fi" ? "Uutta" : "What's new"}: ${row.title}`,
            url: "/whats-new", tag: `openjury-announcement-${row.announcement_id}`,
          }), { vapidDetails, TTL: 86_400, urgency: "normal", timeout: Math.min(5_000, budget.deadline - Date.now() - 1_000) });
          outcome = "sent";
        } catch (error) {
          const status = (error as { statusCode?: number }).statusCode;
          if (status === 404 || status === 410) outcome = "expired";
        }
      }
    }
    const ack = await service.rpc("finish_announcement_push", {
      p_id: row.id, p_claim_token: row.claim_token, p_outcome: outcome,
    });
    if (ack.error || ack.data !== true || outcome === "retry") return false;
  }
  const complete = await service.rpc("all_announcement_push_sent");
  return !complete.error && complete.data === true;
}
