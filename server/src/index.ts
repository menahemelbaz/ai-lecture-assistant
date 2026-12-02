// Entry point: load configuration, wire the OpenAI providers, start listening.

import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import {
    createOpenAiChatProvider,
    createOpenAiTranscriptionProvider,
} from "./openai.js";

const config = loadConfig();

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
