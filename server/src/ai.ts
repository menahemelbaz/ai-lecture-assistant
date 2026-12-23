// Provider interfaces the routes depend on. The OpenAI implementation lives in
// openai.ts; tests pass fakes. Keeping transcription behind its own interface
// lets us swap in another speech-to-text provider (e.g. a self-hosted
// ivrit.ai model) by configuration, without touching the extension.

export type AiErrorKind =
  // OpenAI rate-limited or out of quota on the server's own account.
  | "rate_limited"
  // OpenAI did not answer in time.
  | "timeout"
  // Any other upstream failure (network, 5xx, rejected request, bad output).
  | "upstream_failed";

export type AiResult<T> =
  { ok: true; data: T } | { ok: false; errorKind: AiErrorKind; error: string };

/**
 * OpenAI's image `detail`: "low" is a fixed small token cost per image, "high"
 * reads fine print (more tokens), "auto" lets the model choose.
 */
export type ImageDetail = "low" | "high" | "auto";

/**
 * One part of a multi-part message, in OpenAI's Chat Completions format.
 * Images are sent inline as a data: URL, never as a link the model fetches.
 */
export type ChatContentPart =
  | { type: "text"; text: string }
  | { type: "image_url"; image_url: { url: string; detail: ImageDetail } };

export interface ChatMessage {
  role: "system" | "user" | "assistant";
  /** A plain string (every text feature) or parts (text + image, board capture). */
  content: string | ChatContentPart[];
}

export interface ChatRequest {
  messages: ChatMessage[];
  reasoningEffort: "none" | "low" | "medium" | "high";
  maxCompletionTokens: number;
  json?: boolean;
  /**
   * Sent as OpenAI's `prompt_cache_key`: requests with the same key are
   * routed together, which improves cache hits on a shared prompt prefix.
   */
  cacheKey?: string;
  /**
   * Longest time for this call, including reading the response. It can only
   * shorten the provider's own timeout, which applies when this is not set.
   */
  timeoutMs?: number;
}

/** Token counts reported by OpenAI, logged so real costs can be measured. */
export interface ChatUsage {
  promptTokens: number;
  cachedPromptTokens: number;
  completionTokens: number;
  reasoningTokens: number;
}

export interface ChatProvider {
  readonly model: string;
  complete(request: ChatRequest): Promise<AiResult<{ text: string; usage: ChatUsage | null }>>;
}

export interface TranscriptionProvider {
  readonly model: string;
  transcribe(wav: Buffer): Promise<AiResult<{ text: string }>>;
}

export interface AiProviders {
  chat: ChatProvider;
  transcription: TranscriptionProvider;
}
