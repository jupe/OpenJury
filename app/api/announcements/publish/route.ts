import { backendConfiguration, dispatchAuthorized, json, pushClient } from "@/lib/web-push";
import { updateNotes } from "@/lib/whats-new";

export const runtime = "nodejs";

/** Called only after production smoke tests; the request cannot supply content. */
export async function POST(request: Request) {
  const authorized = dispatchAuthorized(request);
  if (authorized !== true) return authorized;
  const config = backendConfiguration(true);
  if (!config?.serviceKey) return json({ error: "Announcement publication is not configured" }, 503);
  try {
    const service = pushClient(config.url, config.serviceKey);
    for (const note of updateNotes) {
      const result = await service.rpc("publish_app_announcement", {
        p_id: note.id, p_notify: note.notify, p_title_en: note.en.title, p_title_fi: note.fi.title,
      });
      if (result.error) {
        console.error("Announcement publication failed", { id: note.id, code: result.error.code });
        return json({ error: "Unable to publish updates" }, 503);
      }
    }
    return json({ published: true });
  } catch {
    console.error("Announcement publication unavailable");
    return json({ error: "Unable to publish updates" }, 503);
  }
}
