// OpenAI implementation of the provider interfaces, using plain fetch (Node 22
// has fetch, FormData and Blob built in) so the server needs no OpenAI SDK.

import type {
  AiErrorKind,
  AiResult,
  ChatProvider,
  ChatRequest,
  ChatUsage,
  TranscriptionProvider,
} from "./ai.js";

const CHAT_COMPLETIONS_URL = "https://api.openai.com/v1/chat/completions";
const TRANSCRIPTIONS_URL = "https://api.openai.com/v1/audio/transcriptions";

interface OpenAiOptions {
  apiKey: string;
  timeoutMs: number;
}

function classifyStatus(status: number): AiErrorKind {
  return status === 429 ? "rate_limited" : "upstream_failed";
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const signal = init.signal
    ? AbortSignal.any([controller.signal, init.signal])
    : controller.signal;

  try {
    return await fetch(url, { ...init, signal });
  } finally {
    clearTimeout(timeoutId);
  }
}

/** Short identifiers only ("invalid_request_error", "ECONNRESET"), never free text. */
const SAFE_CODE_PATTERN = /^[a-z0-9_.-]{1,64}$/i;

function safeCode(value: unknown): string | null {
  return typeof value === "string" && SAFE_CODE_PATTERN.test(value) ? value : null;
}

/**
 * Describes a failed fetch for the server log in fixed words. The error's own
 * message is never used: a JSON parse error quotes the response, which may hold
 * lecture text.
 */
function describeFetchError(err: unknown): { errorKind: AiErrorKind; error: string } {
  const error = err as { name?: unknown; code?: unknown; cause?: { code?: unknown } } | null;

  // AbortSignal.timeout() (a per-request timeout) rejects with TimeoutError.
  if (error?.name === "AbortError" || error?.name === "TimeoutError") {
    return { errorKind: "timeout", error: "OpenAI request timed out." };
  }

  // fetch reports network failures as a TypeError whose cause has the code.
  const code = safeCode(error?.cause?.code) ?? safeCode(error?.code);

  return {
    errorKind: "upstream_failed",
    error: `Error communicating with OpenAI${code ? ` (${code})` : ""}.`,
  };
}

/**
 * Describes OpenAI's error reply for the server log: the HTTP status, plus the
 * error's type and code when they are short identifiers. The body and its
 * message are never used, because they may quote the request.
 */
async function describeErrorResponse(api: string, response: Response): Promise<string> {
  let details = "";

  try {
    const body = (await response.json()) as {
      error?: { type?: unknown; code?: unknown } | null;
    } | null;
    const type = safeCode(body?.error?.type);
    const code = safeCode(body?.error?.code);

    details = `${type ? ` type=${type}` : ""}${code ? ` code=${code}` : ""}`;
  } catch {
    // Not JSON, or the body could not be read: the status is enough.
  }

  return `OpenAI ${api} returned ${response.status}.${details}`;
}

function parseUsage(raw: unknown): ChatUsage | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  const usage = raw as {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
    completion_tokens_details?: { reasoning_tokens?: number };
  };

  return {
    promptTokens: usage.prompt_tokens ?? 0,
    cachedPromptTokens: usage.prompt_tokens_details?.cached_tokens ?? 0,
    completionTokens: usage.completion_tokens ?? 0,
    reasoningTokens: usage.completion_tokens_details?.reasoning_tokens ?? 0,
  };
}

export function createOpenAiChatProvider(model: string, options: OpenAiOptions): ChatProvider {
  return {
    model,
    async complete(request: ChatRequest) {
      const body: Record<string, unknown> = {
        model,
        // ChatMessage already uses OpenAI's shape for both string
        // content and content parts (text + image_url), so it is sent as is.
        messages: request.messages,
        reasoning_effort: request.reasoningEffort,
        max_completion_tokens: request.maxCompletionTokens,
      };

      if (request.json) {
        body.response_format = { type: "json_object" };
      }

      if (request.cacheKey) {
        body.prompt_cache_key = request.cacheKey;
      }

      try {
        const response = await fetchWithTimeout(
          CHAT_COMPLETIONS_URL,
          {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${options.apiKey}`,
            },
            body: JSON.stringify(body),
            // Unlike the default timeout, this signal also covers reading
            // the response body.
            signal:
              request.timeoutMs === undefined ? undefined : AbortSignal.timeout(request.timeoutMs),
          },
          options.timeoutMs,
        );

        if (!response.ok) {
          return {
            ok: false,
            errorKind: classifyStatus(response.status),
            error: await describeErrorResponse("chat", response),
          };
        }

        const data = (await response.json()) as {
          choices?: { message?: { content?: string } }[];
          usage?: unknown;
        };

        const text = data.choices?.[0]?.message?.content?.trim();

        if (!text) {
          return {
            ok: false,
            errorKind: "upstream_failed",
            error: "OpenAI chat returned an empty response.",
          };
        }

        return { ok: true, data: { text, usage: parseUsage(data.usage) } };
      } catch (err) {
        return { ok: false, ...describeFetchError(err) };
      }
    },
  };
}

export function createOpenAiTranscriptionProvider(
  model: string,
  options: OpenAiOptions,
): TranscriptionProvider {
  return {
    model,
    async transcribe(wav: Buffer): Promise<AiResult<{ text: string }>> {
      const form = new FormData();
      form.append("file", new Blob([new Uint8Array(wav)], { type: "audio/wav" }), "audio.wav");
      form.append("model", model);
      form.append("response_format", "json");

      try {
        const response = await fetchWithTimeout(
          TRANSCRIPTIONS_URL,
          {
            method: "POST",
            // No Content-Type header: fetch sets the multipart boundary.
            headers: { Authorization: `Bearer ${options.apiKey}` },
            body: form,
          },
          options.timeoutMs,
        );

        if (!response.ok) {
          return {
            ok: false,
            errorKind: classifyStatus(response.status),
            error: await describeErrorResponse("transcription", response),
          };
        }

        const data = (await response.json()) as { text?: string };

        return { ok: true, data: { text: (data.text ?? "").trim() } };
      } catch (err) {
        return { ok: false, ...describeFetchError(err) };
      }
    },
  };
}
