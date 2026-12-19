import { readFile } from "node:fs/promises";
import { test as base, expect } from "@playwright/test";
import { PGlite, type Results } from "@electric-sql/pglite";
import { migratedSnapshot } from "./database-snapshot";

export { expect };

export type Role = "authenticated" | "anon" | "service_role";

/**
 * One test's view of the migrated database. Everything runs in a transaction
 * that is rolled back afterwards, so tests share one loaded database per
 * worker yet never see each other's rows. Each call runs in its own savepoint:
 * a failing statement (as in `rejects.toThrow`) does not abort the test.
 */
export type TestDatabase = {
  query<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<Results<T>>;
  exec(sql: string): Promise<void>;
  /** Acts as this user (auth.uid()) with the given database role. */
  as(userId: string, role?: Role): Promise<void>;
  /** Back to the table owner, which bypasses grants and row-level security. */
  owner(): Promise<void>;
};

async function guarded<T>(pg: PGlite, run: () => Promise<T>) {
  await pg.exec("savepoint unit_call");
  try {
    const result = await run();
    await pg.exec("release savepoint unit_call");
    return result;
  } catch (error) {
    await pg.exec("rollback to savepoint unit_call; release savepoint unit_call");
    throw error;
  }
}

function view(pg: PGlite): TestDatabase {
  return {
    query: (sql, params) => guarded(pg, () => pg.query(sql, params)),
    exec: async (sql) => { await guarded(pg, () => pg.exec(sql)); },
    as: async (userId, role = "authenticated") => {
      await pg.exec("reset role");
      await pg.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);
      await pg.exec(`set role ${role}`);
    },
    owner: async () => { await pg.exec("reset role"); },
  };
}

export const test = base.extend<{ db: TestDatabase }, { database: PGlite }>({
  // Loaded once per worker from the snapshot built in global setup: worker
  // fixtures do not count towards a test's duration budget.
  database: [async ({}, provide) => {
    const path = process.env.OPENJURY_TEST_DB_SNAPSHOT || await migratedSnapshot();
    const pg = await PGlite.create({ loadDataDir: new Blob([await readFile(path)]) });
    // The first statements after loading are slow; pay for them here, not in a test.
    await warmUp(pg, async (db) => {
      await db.exec("insert into auth.users(id,email) values ('00000000-0000-4000-8000-0000000000ff','warm@example.com')");
      await db.as("00000000-0000-4000-8000-0000000000ff");
      await db.query("select public.my_confirmed_email()");
      await db.owner();
    });
    await provide(pg);
    await pg.close();
  }, { scope: "worker" }],
  db: async ({ database }, provide) => {
    await database.exec("begin");
    const db = view(database);
    try {
      await provide(db);
    } finally {
      await database.exec("rollback");
    }
  },
});

/**
 * Runs the given statements once per worker, outside any test, so the first
 * test that calls a PL/pgSQL function does not pay for compiling it. Use from
 * test.beforeAll, which does not count towards the duration budget.
 */
export async function warmUp(database: PGlite, run: (db: TestDatabase) => Promise<unknown>) {
  await database.exec("begin");
  const db = view(database);
  try {
    await run(db).catch(() => undefined);
  } finally {
    await database.exec("rollback");
  }
}
