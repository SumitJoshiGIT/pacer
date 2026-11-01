import { assertSafeBaseUrl } from "./safe-url.js";
import type OpenAI from "openai";
import type { APIError } from "openai";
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

const DEEPSEEK_BASE_URL = "https://api.deepseek.com";

let client: OpenAI | undefined;
let APIErrorCtor: typeof APIError | undefined;

async function getDeepSeekClient(config?: ProviderConfig): Promise<OpenAI> {
  if (config) {
    const apiKey = config.apiKey ?? process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
      throw new Error("DEEPSEEK_API_KEY is not configured");
    }
    if (config.baseUrl) await assertSafeBaseUrl(config.baseUrl);
    const mod = await import("openai");
    APIErrorCtor = mod.APIError;
    return new mod.default({ apiKey, baseURL: config.baseUrl ?? DEEPSEEK_BASE_URL });
  }
  if (!client) {
    const apiKey = process.env.DEEPSEEK_API_KEY;
    if (!apiKey) {
      throw new Error("DEEPSEEK_API_KEY is not configured");
    }
    // DeepSeek's API is OpenAI-compatible — same SDK, just a different
    // baseURL and key. No separate DeepSeek SDK dependency needed.
    // Confirmed via api-docs.deepseek.com: the compatibility layer is NOT a
    // perfect mirror of OpenAI's own API — see getRetrievalModel()'s
    // sibling calls below using `max_tokens`, not OpenAI's newer
    // `max_completion_tokens`, and no `reasoning_effort` param at all.
    const mod = await import("openai");
    APIErrorCtor = mod.APIError;
    client = new mod.default({ apiKey, baseURL: DEEPSEEK_BASE_URL });
  }
  return client;
}

// deepseek-v4-flash — DeepSeek's own pricing docs (api-docs.deepseek.com/
// quick_start/pricing, checked Aug 2026) explicitly flag an upcoming price
// increase ("a significant increase expected"). Re-check that page before
// relying on this being the cheapest option long-term.
function getRetrievalModel(config?: ProviderConfig): string {
  return config?.model ?? process.env.DEEPSEEK_RETRIEVAL_MODEL ?? "deepseek-v4-flash";
}

function getDocsGenerationModel(config?: ProviderConfig): string {
  return config?.model ?? process.env.DEEPSEEK_DOCS_GENERATION_MODEL ?? "deepseek-v4-pro";
}

function isDeepSeekError(err: unknown): boolean {
  return APIErrorCtor !== undefined && err instanceof APIErrorCtor;
}

async function* textDeltasFrom(
  stream: AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>,
  resolveUsage: (usage: TokenUsage) => void
): AsyncIterable<string> {
  // stream_options.include_usage is requested below on the same TS surface
  // OpenAI's SDK exposes, but whether DeepSeek's server actually honors it
  // is UNVERIFIED (no live DeepSeek key in this environment) — matches
  // this file's own existing convention of flagging vendor divergences
  // rather than assuming OpenAI-compatible means byte-identical behavior.
  // Warn loudly if it's never populated, so silent under-billing has a
  // visible signal instead of quietly happening forever.
  let usage: TokenUsage | undefined;
  for await (const chunk of stream) {
    const delta = chunk.choices[0]?.delta?.content;
    if (delta) {
      yield delta;
    }
    if (chunk.usage) {
      usage = { inputTokens: chunk.usage.prompt_tokens, outputTokens: chunk.usage.completion_tokens };
    }
  }
  if (!usage) {
    console.warn("[deepseek-client] stream completed with no usage chunk — DeepSeek may not honor stream_options.include_usage; this call is unmetered");
  }
  resolveUsage(usage ?? { inputTokens: 0, outputTokens: 0 });
}

/**
 * Bot Q&A synthesis — see claude-client.ts's synthesizeAnswer() for the
 * shared NFR-3.2 contract and its KNOWN LIMITATION note (applies here too).
 */
export async function synthesizeAnswer(input: SynthesizeAnswerInput, config?: ProviderConfig): Promise<SynthesizeAnswerResult> {
  const { promise: usage, resolve: resolveUsage } = createDeferred<TokenUsage>();
  const result = await runWithFallback(async () => {
    const deepseek = await getDeepSeekClient(config);
    const stream = await deepseek.chat.completions.create({
      model: getRetrievalModel(config),
      max_tokens: 1024,
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: "system", content: input.citationInstructions ?? DEFAULT_CITATION_INSTRUCTIONS },
        { role: "user", content: buildAnswerPrompt(input) }
      ]
    });
    return textDeltasFrom(stream, resolveUsage);
  }, isDeepSeekError);

  if (!result.ok) {
    return result;
  }
  return { ok: true, stream: result.value, usage };
}

export async function generateDocsSynthesis(input: GenerateDocsSynthesisInput, config?: ProviderConfig): Promise<GenerateDocsSynthesisResult> {
  const result = await runWithFallback(async () => {
    const deepseek = await getDeepSeekClient(config);
    const response = await deepseek.chat.completions.create({
      model: getDocsGenerationModel(config),
      max_tokens: 4096,
      messages: [{ role: "user", content: buildDocsPrompt(input) }]
    });

    const text = response.choices[0]?.message?.content;
    if (!text) {
      throw new Error("DeepSeek response contained no text");
    }
    const usage: TokenUsage = {
      inputTokens: response.usage?.prompt_tokens ?? 0,
      outputTokens: response.usage?.completion_tokens ?? 0
    };
    return { text, usage };
  }, isDeepSeekError);

  if (!result.ok) {
    return result;
  }
  return { ok: true, text: result.value.text, usage: result.value.usage };
}
