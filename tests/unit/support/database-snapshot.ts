import { createHash } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

// Replaying every migration takes seconds, so it happens once: the migrated
// database is dumped to a file keyed by the SQL that produced it, and each
// test worker loads that file instead (see fixtures.ts).
const sources = async () => {
  const migrations = (await readdir("supabase/migrations")).filter((name) => name.endsWith(".sql")).sort();
  return [["lib/demo/supabaseShim.sql", await readFile("lib/demo/supabaseShim.sql", "utf8")] as const,
    ...await Promise.all(migrations.map(async (name) =>
      [`supabase/migrations/${name}`, await readFile(`supabase/migrations/${name}`, "utf8")] as const))];
};

export const snapshotDirectory = process.env.OPENJURY_TEST_DB_CACHE || join("node_modules", ".cache", "openjury-test-db");

/** Returns the path of a migrated database dump, building it only when the SQL changed. */
export async function migratedSnapshot() {
  const files = await sources();
  // A dump is only readable by the PGlite release that wrote it.
  const pglite = JSON.parse(await readFile("node_modules/@electric-sql/pglite/package.json", "utf8")).version;
  const hash = createHash("sha256").update(`pglite ${pglite}\0`);
  for (const [name, sql] of files) hash.update(name).update("\0").update(sql).update("\0");
  const path = join(snapshotDirectory, `${hash.digest("hex").slice(0, 16)}.tar`);
  if (existsSync(path)) return path;
  const db = await PGlite.create();
  try {
    for (const [, sql] of files) await db.exec(sql);
    const dump = await db.dumpDataDir("none");
    await mkdir(snapshotDirectory, { recursive: true });
    // Written then renamed, so a concurrent reader never sees a partial file.
    const partial = `${path}.${process.pid}.partial`;
    await writeFile(partial, Buffer.from(await dump.arrayBuffer()));
    await rename(partial, path);
  } finally {
    await db.close();
  }
  return path;
}
