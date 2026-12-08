// Entry point: load configuration, connect to Postgres and apply migrations,
// wire the OpenAI providers and the Google token verifier, start listening.

import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { runMigrations } from "./db/migrate.js";
import { PgUsageStore } from "./db/pgStore.js";
import { createPool } from "./db/pool.js";
import { createGoogleTokenVerifier } from "./google.js";
import {
    createOpenAiChatProvider,
    createOpenAiTranscriptionProvider,
} from "./openai.js";

const config = loadConfig();

const pool = createPool(config.database);

try {
    const applied = await runMigrations(pool);
    console.log(JSON.stringify({ msg: "migrations_done", applied }));
} catch (err) {
    console.error(JSON.stringify({ msg: "migrations_failed", error: (err as Error).message }));
    await pool.end().catch(() => {});
    process.exit(1);
}

const openAiOptions = {
    apiKey: config.openaiApiKey,
    timeoutMs: config.openaiTimeoutMs,
};

const app = buildApp({
    config,
    ai: {
        chat: createOpenAiChatProvider(config.models.chat, openAiOptions),
        transcription: createOpenAiTranscriptionProvider(
            config.models.transcribe,
            openAiOptions
        ),
    },
    store: new PgUsageStore(pool),
    googleVerifier: createGoogleTokenVerifier({ clientId: config.auth.googleClientId }),
});

// Let in-flight requests finish when the platform stops the instance.
for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
        app.log.info({ signal }, "shutting_down");
        app.close().then(
            () => process.exit(0),
            () => process.exit(1)
        );
    });
}

try {
    await app.listen({ port: config.port, host: config.host });
} catch (err) {
    app.log.error(err);
    process.exit(1);
}
