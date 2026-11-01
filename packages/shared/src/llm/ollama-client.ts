import { assertSafeBaseUrl } from "./safe-url.js";
import {
  DEFAULT_CITATION_INSTRUCTIONS,
  runWithFallback,
  createDeferred,
  type SynthesizeAnswerInput,
  type SynthesizeAnswerResult,
  type GenerateDocsSynthesisInput,
  type GenerateDocsSynthesisResult,
  type TokenUsage, buildAnswerPrompt, buildDocsPrompt } from "./shared.js";
import type { ProviderConfig } from "./provider.js";

// Ollama has no SDK dependency here (matches the codebase's minimal-
// dependency instinct — same reasoning deepseek-client.ts reuses the
// `openai` package instead of adding a DeepSeek-specific one). Its native
// /api/chat endpoint is simple enough that a plain fetch() is less code
// than a dependency would be.
export class OllamaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OllamaError";
  }
}

export function isOllamaError(err: unknown): boolean {
  return err instanceof OllamaError;
}

function resolveBaseUrl(config?: ProviderConfig): string {
  const baseUrl = config?.baseUrl ?? process.env.OLLAMA_BASE_URL;
  if (!baseUrl) {
    throw new OllamaError("Ollama base URL is not configured");
  }
  return baseUrl.replace(/\/+$/, "");
}

function resolveHeaders(config?: ProviderConfig): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const apiKey = config?.apiKey ?? process.env.OLLAMA_API_KEY;
  // No key required by default — Ollama is typically self-hosted with no
  // auth in front of it. When one is configured (a reverse-proxied/auth-
  // gated setup), send it as a bearer token.
  if (apiKey) {
    headers.Authorization = `Bearer ${apiKey}`;
  }
  return headers;
}

function getRetrievalModel(config?: ProviderConfig): string {
  return config?.model ?? process.env.OLLAMA_RETRIEVAL_MODEL ?? "llama3.1";
}

function getDocsGenerationModel(config?: ProviderConfig): string {
  return config?.model ?? process.env.OLLAMA_DOCS_GENERATION_MODEL ?? "llama3.1";
}

async function requestChat(
  config: ProviderConfig | undefined,
  model: string,
  messages: Array<{ role: string; content: string }>,
  stream: boolean
): Promise<Response> {
  const baseUrl = resolveBaseUrl(config);
  // Only a caller-supplied URL: OLLAMA_BASE_URL is our own deployment's config.
  if (config?.baseUrl) await assertSafeBaseUrl(config.baseUrl);
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/chat`, {
      method: "POST",
      headers: resolveHeaders(config),
      body: JSON.stringify({ model, stream, messages }),
      // A redirect would otherwise walk straight past the check above.
      redirect: "error"
    });
  } catch (err) {
    // Unreachable host, connection refused, DNS failure, etc. — none of
    // these produce an HTTP response to inspect, so they're wrapped here
    // rather than left as raw fetch/TypeError instances.
    throw new OllamaError(`Failed to reach Ollama at ${baseUrl}: ${(err as Error).message}`);
  }
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new OllamaError(`Ollama request failed (${response.status}): ${body || response.statusText}`);
  }
  return response;
}

interface OllamaChatChunk {
  message?: { content?: string };
  done?: boolean;
  // Ollama's own generation-stats fields on the final (done:true) line —
  // prompt_eval_count/eval_count are its input/output token-count
  // equivalents per Ollama's public API docs. UNVERIFIED against a live
  // instance in this pass (no bundled SDK/types to check locally) — warn
  // loudly rather than silently under-billing if they never show up.
  prompt_eval_count?: number;
  eval_count?: number;
}

// Ollama's native streaming response is newline-delimited JSON, not SSE
// (contrast apps/web/lib/sse-client.ts's `\n\n`-delimited frame parser) —
// one JSON object per line, no "data: " prefix, no event names.
async function* textDeltasFrom(response: Response, resolveUsage: (usage: TokenUsage) => void): AsyncIterable<string> {
  const body = response.body;
  if (!body) {
    throw new OllamaError("Ollama response had no body");
  }
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let usage: TokenUsage | undefined;

  function captureUsage(chunk: OllamaChatChunk): void {
    if (chunk.done && (chunk.prompt_eval_count !== undefined || chunk.eval_count !== undefined)) {
      usage = { inputTokens: chunk.prompt_eval_count ?? 0, outputTokens: chunk.eval_count ?? 0 };
    }
  }

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      let newlineIndex: number;
      while ((newlineIndex = buffer.indexOf("\n")) !== -1) {
        const line = buffer.slice(0, newlineIndex).trim();
        buffer = buffer.slice(newlineIndex + 1);
        if (!line) continue;
        const chunk = JSON.parse(line) as OllamaChatChunk;
        if (chunk.message?.content) {
          yield chunk.message.content;
        }
        captureUsage(chunk);
      }
    }
    const trailing = buffer.trim();
    if (trailing) {
      const chunk = JSON.parse(trailing) as OllamaChatChunk;
      if (chunk.message?.content) {
        yield chunk.message.content;
      }
      captureUsage(chunk);
    }
  } finally {
    reader.releaseLock();
  }

  if (!usage) {
    console.warn("[ollama-client] stream completed with no prompt_eval_count/eval_count on its done chunk — this call is unmetered");
  }
  resolveUsage(usage ?? { inputTokens: 0, outputTokens: 0 });
}

export async function synthesizeAnswer(input: SynthesizeAnswerInput, config?: ProviderConfig): Promise<SynthesizeAnswerResult> {
  const { promise: usage, resolve: resolveUsage } = createDeferred<TokenUsage>();
  const result = await runWithFallback(async () => {
    const response = await requestChat(
      config,
      getRetrievalModel(config),
      [
        { role: "system", content: input.citationInstructions ?? DEFAULT_CITATION_INSTRUCTIONS },
        { role: "user", content: buildAnswerPrompt(input) }
      ],
      true
    );
    return textDeltasFrom(response, resolveUsage);
  }, isOllamaError);

  if (!result.ok) {
    return result;
  }
  return { ok: true, stream: result.value, usage };
}

export async function generateDocsSynthesis(input: GenerateDocsSynthesisInput, config?: ProviderConfig): Promise<GenerateDocsSynthesisResult> {
  const result = await runWithFallback(async () => {
    const response = await requestChat(
      config,
      getDocsGenerationModel(config),
      [{ role: "user", content: buildDocsPrompt(input) }],
      false
    );
    const body = (await response.json()) as OllamaChatChunk;
    const text = body.message?.content;
    if (!text) {
      throw new OllamaError("Ollama response contained no text");
    }
    const usage: TokenUsage = { inputTokens: body.prompt_eval_count ?? 0, outputTokens: body.eval_count ?? 0 };
    return { text, usage };
  }, isOllamaError);

  if (!result.ok) {
    return result;
  }
  return { ok: true, text: result.value.text, usage: result.value.usage };
}
