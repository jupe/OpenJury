import { migratedSnapshot } from "./database-snapshot";

// Built once before any worker starts; workers inherit the path.
export default async function globalSetup() {
  process.env.OPENJURY_TEST_DB_SNAPSHOT = await migratedSnapshot();
}
