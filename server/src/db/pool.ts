// Postgres connection pool (node-postgres).

import pg from "pg";
import type { ServerConfig } from "../config.js";

export function createPool(database: ServerConfig["database"]): pg.Pool {
    const pool = new pg.Pool({
        connectionString: database.url,
        max: database.poolMax,
        ssl:
            database.ssl === false
                ? undefined
                : { rejectUnauthorized: database.ssl === "verify" },
        connectionTimeoutMillis: 10_000,
        idleTimeoutMillis: 30_000,
    });

    // An idle client losing its connection must not crash the process; the
    // pool replaces it on the next query.
    pool.on("error", (err) => {
        console.error(JSON.stringify({ msg: "db_pool_error", error: err.message }));
    });

    return pool;
}
