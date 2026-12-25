import { MEDIA_BUCKET } from "@/lib/media";
import type { pushClient } from "@/lib/web-push";

const BATCH = 100;

/**
 * Removes the private files of deleted competitions from Storage. Whatever
 * fails or does not fit in the time left is found again on the next run.
 */
export async function removeDeletedCompetitionMedia(service: ReturnType<typeof pushClient>, deadline: number) {
  if (deadline - Date.now() <= 6_000) return;
  const { data, error } = await service.rpc("get_deleted_competition_media");
  if (error) {
    console.error("Deleted competition media lookup failed", { code: error.code });
    return;
  }
  const names = ((data || []) as { name: string }[]).map((item) => item.name);
  for (let offset = 0; offset < names.length && deadline - Date.now() > 6_000; offset += BATCH) {
    const removed = await service.storage.from(MEDIA_BUCKET).remove(names.slice(offset, offset + BATCH));
    if (removed.error) {
      console.error("Deleted competition media cleanup failed; next interval will retry");
      return;
    }
  }
}
