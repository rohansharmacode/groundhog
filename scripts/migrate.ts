/** pnpm db:migrate: apply db/schema.sql to DATABASE_URL. The schema uses IF NOT EXISTS, so a second run changes nothing. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getPool } from "../lib/db";

async function main() {
  if (!process.env.DATABASE_URL && !process.env.VERCEL) {
    console.log("migrate: DATABASE_URL not set, skipped (local build)");
    return;
  }
  const sql = readFileSync(join(__dirname, "..", "db", "schema.sql"), "utf8");
  const pool = getPool();
  try {
    await pool.query(sql);
    console.log("migrate: db/schema.sql applied");
  } finally {
    await pool.end();
  }
}

main().catch((e: Error) => {
  console.error(`migrate: failed: ${e.message}`);
  process.exit(1);
});
