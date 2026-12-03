/**
 * pnpm app:setup. Runs in the Vercel build, after db:migrate. Production builds only.
 * Never fails the build: a CREEM or database error is logged (message only, no secret) and the deploy ships.
 */
import { runSetup } from "../lib/setup";

async function main() {
  if (process.env.VERCEL && process.env.VERCEL_ENV !== "production") {
    console.log(`app:setup: skipped (VERCEL_ENV=${process.env.VERCEL_ENV ?? "unset"})`);
    return;
  }
  if (!process.env.DATABASE_URL) {
    console.log("app:setup: skipped (DATABASE_URL is not set)");
    return;
  }
  const out = await runSetup();
  console.log(`app:setup: done (webhook ${out.webhook_id ?? "none"}, demo balance ${out.balance ?? "?"})`);
}

main()
  .catch((e: Error) => {
    console.error(`app:setup: failed, deploy continues: ${String(e.message).slice(0, 200)}`);
  })
  .finally(() => process.exit(0));
