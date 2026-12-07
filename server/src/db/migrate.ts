// Applies the plain SQL files in server/migrations (NNN_name.sql) in name
// order, each once and in its own transaction. Runs at startup. A Postgres
// advisory lock makes a second instance starting at the same time wait
// instead of applying the same migration twice.
//
// The SQL files are read from the source folder at runtime: this file
// compiles to dist/src/db/migrate.js, three levels below server/.

import { readdir, readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import type pg from "pg";

export const MIGRATIONS_DIR = fileURLToPath(new URL("../../../migrations/", import.meta.url));

// Arbitrary constant identifying this app's migration lock.
const MIGRATION_LOCK_ID = 7_312_604_118;

const MIGRATION_FILE = /^\d{3}_[a-z0-9_]+\.sql$/;

export async function runMigrations(
    pool: pg.Pool,
    dir: string = MIGRATIONS_DIR
): Promise<string[]> {
    const files = (await readdir(dir)).filter((f) => MIGRATION_FILE.test(f)).sort();
    const client = await pool.connect();
    const applied: string[] = [];

    try {
        await client.query("SELECT pg_advisory_lock($1)", [MIGRATION_LOCK_ID]);

        try {
            await client.query(`
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    name       text        PRIMARY KEY,
                    applied_at timestamptz NOT NULL DEFAULT now()
                )
            `);

            const done = new Set(
                (await client.query<{ name: string }>("SELECT name FROM schema_migrations")).rows.map(
                    (r) => r.name
                )
            );

            for (const file of files) {
                if (done.has(file)) {
                    continue;
                }

                const sql = await readFile(`${dir}/${file}`, "utf8");

                await client.query("BEGIN");
                try {
                    await client.query(sql);
                    await client.query("INSERT INTO schema_migrations (name) VALUES ($1)", [file]);
                    await client.query("COMMIT");
                } catch (err) {
                    await client.query("ROLLBACK");
                    throw new Error(`Migration ${file} failed: ${(err as Error).message}`);
                }

                applied.push(file);
            }
        } finally {
            await client.query("SELECT pg_advisory_unlock($1)", [MIGRATION_LOCK_ID]);
        }
    } finally {
        client.release();
    }

    return applied;
}
