import type { SupabaseClient } from "@supabase/supabase-js";

/** The private bucket of entry photos and vote-only pictures. */
export const MEDIA_BUCKET = "competition-submissions";
export const MAX_MEDIA_SIZE = 10 * 1024 * 1024;
export const MEDIA_TYPES = new Map([
  ["image/jpeg", "jpg"],
  ["image/png", "png"],
  ["image/webp", "webp"],
  ["image/heic", "heic"],
  ["image/heif", "heif"],
]);
const EXTENSION_TYPES: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif",
};

/**
 * The file's image type. Some Android pickers and camera apps hand over
 * photos with no type (or a generic one), so the file name decides then.
 */
export function mediaType(file: File) {
  if (MEDIA_TYPES.has(file.type)) return file.type;
  if (file.type && file.type !== "application/octet-stream") return file.type;
  return EXTENSION_TYPES[file.name.split(".").pop()?.toLowerCase() ?? ""] ?? file.type;
}

/**
 * A photo over the size limit, scaled down to fit when the browser can decode
 * it (phone cameras save 50 MB+ shots). Anything else is returned unchanged
 * and checked by the caller.
 */
export async function fitImage(file: File): Promise<File> {
  if (file.size <= MAX_MEDIA_SIZE || !MEDIA_TYPES.has(mediaType(file)) || !("createImageBitmap" in window)) return file;
  try {
    const bitmap = await createImageBitmap(file);
    for (const longest of [4096, 3072, 2048]) {
      const scale = Math.min(1, longest / Math.max(bitmap.width, bitmap.height));
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(bitmap.width * scale);
      canvas.height = Math.round(bitmap.height * scale);
      canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
      if (blob && blob.size <= MAX_MEDIA_SIZE) {
        bitmap.close();
        return new File([blob], file.name.replace(/\.[^.]*$/, "") + ".jpg", { type: "image/jpeg" });
      }
    }
    bitmap.close();
  } catch {
    // HEIC and the like do not decode in most browsers: the size check explains.
  }
  return file;
}

/** A picked file that can be uploaded as it is, after fitImage. */
export function acceptedImage(file: File) {
  return MEDIA_TYPES.has(mediaType(file)) && file.size >= 1 && file.size <= MAX_MEDIA_SIZE;
}

const ABANDONED_AFTER = 60 * 60 * 1000;

/**
 * Uploads a vote-only draft's picture. The folder takes only a few unused
 * pictures, so when that fails, ones left by earlier failures are removed and
 * the upload is tried once more. A recent one may be another admin's, about to
 * be put to use, so only older ones go. Storage policies protect the one in use.
 */
export async function uploadVoteImage(client: SupabaseClient, competitionId: string, file: File, inUse: string | null) {
  const folder = `${competitionId}/vote-image`;
  try {
    return await uploadImage(client, folder, file);
  } catch (failure) {
    const { data } = await client.storage.from(MEDIA_BUCKET).list(folder);
    const unused = (data ?? [])
      .filter((object) => Date.parse(object.created_at ?? "") < Date.now() - ABANDONED_AFTER)
      .map((object) => `${folder}/${object.name}`)
      .filter((key) => key !== inUse);
    if (!unused.length) throw failure;
    const { error } = await client.storage.from(MEDIA_BUCKET).remove(unused);
    if (error) throw failure;
    return uploadImage(client, folder, file);
  }
}

/** Uploads one image into the folder under a random name and returns its key. */
export async function uploadImage(client: SupabaseClient, folder: string, file: File) {
  const type = mediaType(file);
  const extension = MEDIA_TYPES.get(type);
  if (!extension) throw new Error("Choose a supported image type.");
  const key = `${folder}/${crypto.randomUUID()}.${extension}`;
  const { error } = await client.storage
    .from(MEDIA_BUCKET)
    // Storage reads the type from the file itself (sent as a form part),
    // so a file that came without one gets it set here.
    .upload(key, file.type === type ? file : new File([file], file.name, { type }), {
      cacheControl: "0",
      contentType: type,
      upsert: false,
    });
  if (error) throw error;
  return key;
}
