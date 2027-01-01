// Clears everything created by using the app, in a LOCAL database only. Setup (users, locations, item types...) stays.
// What goes and what stays is listed in scripts/reset-test-data.sql, which this runs.
// Usage: npm run db:reset
import { readFile } from "node:fs/promises";
import { createInterface } from "node:readline/promises";
import postgres from "postgres";

const url = process.env.DATABASE_URL;
if (!url) throw new Error("DATABASE_URL is not set.");

const { hostname, pathname } = new URL(url);
if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) {
  console.error(`Refusing to reset: the database is on "${hostname}", not on this computer.`);
  process.exit(1);
}

const prompt = createInterface({ input: process.stdin, output: process.stdout });
const answer = await prompt.question(`This deletes all activity data in "${pathname.slice(1)}" on ${hostname}. Type reset to go on: `);
prompt.close();
if (answer.trim() !== "reset") {
  console.log("Nothing was changed.");
  process.exit(0);
}

const file = await readFile("scripts/reset-test-data.sql", "utf8");
const script = file.replace("set_config('app.confirm_reset', 'no', true)", "set_config('app.confirm_reset', 'yes', true)");

const sql = postgres(url, { max: 1, onnotice: () => {} });
try {
  // One transaction: if any step fails, nothing is deleted.
  await sql.unsafe(script);
  console.log("Data reset. Users, locations, item types and other setup were kept.");
} finally {
  await sql.end();
}
