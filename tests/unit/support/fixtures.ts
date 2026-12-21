import { readFile } from "node:fs/promises";
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { test as base, expect } from "@playwright/test";
import { PGlite, type Results } from "@electric-sql/pglite";
import { migratedSnapshot } from "./database-snapshot";

export { expect };

// Loading a 40 MB snapshot leaves garbage that a later full collection would
// reclaim in the middle of some test; collect it up front instead.
setFlagsFromString("--expose-gc");
const collectGarbage = runInNewContext("gc") as () => void;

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

/** A parameter as an SQL literal; with standard_conforming_strings only quotes need escaping. */
function literal(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value === "number" || typeof value === "bigint") return String(value);
  if (typeof value === "boolean") return String(value);
  const text = value instanceof Date ? value.toISOString() : typeof value === "string" ? value : JSON.stringify(value);
  return `'${text.replace(/'/g, "''")}'`;
}

/**
 * Speed matters here: a test makes dozens of calls. Each call is one round
 * trip over the simple protocol, which costs a fraction of an extended-protocol
 * query plus separate savepoint statements. Parameters are inlined as literals;
 * like bound parameters, untyped literals take their type from the context.
 */
async function call<T>(pg: PGlite, sql: string, params: unknown[] = []) {
  const statement = sql.replace(/\$(\d+)\b/g, (_, index: string) => literal(params[Number(index) - 1]));
  try {
    const results = await pg.exec(`savepoint unit_call;\n${statement};\nrelease savepoint unit_call`);
    return results.at(-2) as unknown as Results<T>;
  } catch (error) {
    await pg.exec("rollback to savepoint unit_call; release savepoint unit_call");
    throw error;
  }
}

function view(pg: PGlite): TestDatabase {
  return {
    query: (sql, params) => call(pg, sql, params),
    exec: async (sql) => { await call(pg, sql); },
    as: async (userId, role = "authenticated") => {
      await pg.exec(`reset role; select set_config('request.jwt.claim.sub', ${literal(userId)}, false); set role ${role}`);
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
    // So is the first rejection matcher: Playwright loads it on first use.
    await expect(Promise.reject(new Error("warm-up"))).rejects.toThrow("warm-up");
    await warmUp(pg, async (db) => {
      await db.exec("insert into auth.users(id,email) values ('00000000-0000-4000-8000-0000000000ff','warm@example.com')");
      await db.as("00000000-0000-4000-8000-0000000000ff");
      await db.query("select public.my_confirmed_email()");
      // The first error is slow to report; later ones are not.
      await db.exec("select 1/0").catch(() => undefined);
      await db.owner();
    });
    collectGarbage();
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
    await run(db);
    // The first rejected database call checked in a file costs ~150 ms.
    await expect(db.query("select 1/0")).rejects.toThrow("division by zero");
  } finally {
    await database.exec("rollback");
  }
}

/**
 * `test` for a database spec file: `const test = databaseTests();`.
 *
 * The first call of each SQL function in a session is slow (catalog lookups,
 * PL/pgSQL compilation), and so is a file's first checked rejection. Every
 * test body registered here therefore also runs once in `beforeAll`, rolled
 * back and with failures ignored, so each test is timed with its code paths
 * warm. Bodies must use only the `db` fixture.
 */
export function databaseTests() {
  const bodies: ((args: { db: TestDatabase }) => Promise<unknown>)[] = [];
  test.beforeAll(async ({ database }) => {
    for (const body of bodies) await warmUp(database, (db) => body({ db }).catch(() => undefined));
    collectGarbage();
  });
  const register = ((title: string, ...rest: unknown[]) => {
    bodies.push(rest.at(-1) as (typeof bodies)[number]);
    return (test as (...args: unknown[]) => void)(title, ...rest);
  }) as unknown as typeof test;
  return Object.assign(register, test);
}
