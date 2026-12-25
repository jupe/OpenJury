import { expect, test } from "@playwright/test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { uploadVoteImage } from "../../lib/media";

/** Storage whose folder refuses uploads while it holds `limit` unused pictures. */
function storage(names: string[], inUse: string, limit = 5, created = "2026-01-01T00:00:00Z") {
  const objects = new Set(names.map((name) => `c/vote-image/${name}`));
  const bucket = {
    upload: async (key: string) => {
      if ([...objects].filter((object) => object !== inUse).length >= limit) return { error: new Error("denied") };
      objects.add(key);
      return { error: null };
    },
    list: async () => ({ data: [...objects].map((key) => ({ name: key.split("/").at(-1)!, created_at: created })), error: null }),
    remove: async (keys: string[]) => {
      keys.forEach((key) => objects.delete(key));
      return { error: null };
    },
  };
  return { objects, client: { storage: { from: () => bucket } } as unknown as SupabaseClient };
}

const photo = new File(["x"], "box.png", { type: "image/png" });

test("leftover pictures make way for a new one, but the one in use stays", async () => {
  const inUse = "c/vote-image/used.png";
  const { objects, client } = storage(["used.png", "1.png", "2.png", "3.png", "4.png", "5.png"], inUse);
  const key = await uploadVoteImage(client, "c", photo, inUse);
  expect([...objects]).toEqual([inUse, key]);
});

test("a recent unused picture stays, as another admin may be about to use it", async () => {
  const { objects, client } = storage(["1.png"], "c/vote-image/used.png", 1, new Date().toISOString());
  await expect(uploadVoteImage(client, "c", photo, null)).rejects.toThrow("denied");
  expect(objects.size).toBe(1);
});

test("an upload that fails for another reason reports it and removes nothing", async () => {
  const { objects, client } = storage(["used.png"], "c/vote-image/used.png", 0);
  await expect(uploadVoteImage(client, "c", photo, "c/vote-image/used.png")).rejects.toThrow("denied");
  expect(objects.size).toBe(1);
});
