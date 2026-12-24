// Sets a user's plan. Run by the owner in the Render Shell (in server/); there
// is no API route for this on purpose.
//
// Usage:
//   node scripts/set-plan.mjs <email> <tester|free>
//
// Uses DATABASE_URL and DATABASE_SSL from the environment, through the server's
// own code, so it needs the build output (`npm run build`). The user must have
// signed in at least once. Changes nothing unless exactly one user matches.

import { readDatabaseSsl } from "../dist/src/config.js";
import { createPool } from "../dist/src/db/pool.js";

const PLANS = ["tester", "free"];

/** An error whose message is safe and useful to print as is. */
class UserError extends Error {}

function readArguments() {
  const [email, plan, ...rest] = process.argv.slice(2).map((value) => value.trim());

  if (!email || !email.includes("@") || !PLANS.includes(plan) || rest.length > 0) {
    throw new UserError("Usage: node scripts/set-plan.mjs <email> <tester|free>");
  }

  return { email, plan };
}

function readDatabase() {
  const url = process.env.DATABASE_URL?.trim();

  if (!url) {
    throw new UserError("DATABASE_URL is not set.");
  }

  try {
    return { url, ssl: readDatabaseSsl(process.env), poolMax: 1 };
  } catch {
    throw new UserError("DATABASE_SSL must be true, false or no-verify.");
  }
}

/** Returns the old plan. Throws, changing nothing, unless one user matches. */
async function setPlan(client, email, plan) {
  await client.query("BEGIN");

  try {
    const { rows } = await client.query(
      "SELECT id, plan FROM users WHERE lower(email) = lower($1) FOR UPDATE",
      [email],
    );

    if (rows.length !== 1) {
      throw new UserError(
        rows.length === 0
          ? "No user has this email (they must sign in once first). Nothing was changed."
          : `${rows.length} users have this email. Nothing was changed.`,
      );
    }

    await client.query("UPDATE users SET plan = $1 WHERE id = $2", [plan, rows[0].id]);
    await client.query("COMMIT");
    return rows[0].plan;
  } catch (err) {
    await client.query("ROLLBACK").catch(() => {});
    throw err;
  }
}

async function main() {
  const { email, plan } = readArguments();
  const pool = createPool(readDatabase());

  try {
    const client = await pool.connect();

    try {
      const oldPlan = await setPlan(client, email, plan);
      console.log(`Plan changed: ${oldPlan} -> ${plan}`);
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
}

try {
  await main();
} catch (err) {
  // Driver errors can name the host, user or URL, so only their code is shown.
  console.error(
    err instanceof UserError ? err.message : `Failed (${err?.code ?? "unknown error"}).`,
  );
  process.exitCode = 1;
}
