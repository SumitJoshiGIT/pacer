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
  type TokenUsage
} from "./shared.js";
import type { ProviderConfig } from "./provider.js";

let client: OpenAI | undefined;
let APIErrorCtor: typeof APIError | undefined;

async function getOpenAIClient(config?: ProviderConfig): Promise<OpenAI> {
  if (config) {
    const apiKey = config.apiKey ?? process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error("OPENAI_API_KEY is not configured");
    }
    const mod = await import("openai");
    APIErrorCtor = mod.APIError;
    return new mod.default({ apiKey });
  }
  if (!client) {
    const apiKey = process.env.OPENAI_API_KEY;
    if (!apiKey) {
      throw new Error("OPENAI_API_KEY is not configured");
    }
    const mod = await import("openai");
    APIErrorCtor = mod.APIError;
    client = new mod.default({ apiKey });
  }
  return client;
}

// gpt-5-nano — the cheapest current chat-capable model on OpenAI's own
// pricing page ($0.05/$0.40 per 1M) as of Aug 2026, confirmed via
// developers.openai.com/api/docs/pricing (this landscape moves fast —
// re-check before assuming it's still cheapest).
function getRetrievalModel(config?: ProviderConfig): string {
  return config?.model ?? process.env.OPENAI_RETRIEVAL_MODEL ?? "gpt-5-nano";
}

function getDocsGenerationModel(config?: ProviderConfig): string {
  return config?.model ?? process.env.OPENAI_DOCS_GENERATION_MODEL ?? "gpt-5.4";
}

function isOpenAIError(err: unknown): boolean {
  return APIErrorCtor !== undefined && err instanceof APIErrorCtor;
}

async function* textDeltasFrom(
  stream: AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>,
  resolveUsage: (usage: TokenUsage) => void
): AsyncIterable<string> {
  // Only the final chunk (requested via stream_options.include_usage
  // below) carries a non-null `usage` — every other chunk's is null. That
  // final chunk also has an empty `choices` array, which the existing
  // `chunk.choices[0]?.delta?.content` guard already handles safely (no
  // spurious yield).
  let usage: TokenUsage = { inputTokens: 0, outputTokens: 0 };
  for await (const chunk of stream) {
    const delta = chunk.choices[0]?.delta?.content;
    if (delta) {
      yield delta;
    }
    if (chunk.usage) {
      usage = { inputTokens: chunk.usage.prompt_tokens, outputTokens: chunk.usage.completion_tokens };
    }
  }
  resolveUsage(usage);
}

/**
 * Bot Q&A synthesis — see claude-client.ts's synthesizeAnswer() for the
 * shared NFR-3.2 contract and its KNOWN LIMITATION note (applies here too).
 *
 * `reasoning_effort` is included per OpenAI's chat completions type
 * definitions (resources/shared.d.ts's ReasoningEffort), which accept it
 * broadly across the gpt-5.x family — not verified against a live nano/mini
 * call this pass (no API key in this environment).
 */
export async function synthesizeAnswer(input: SynthesizeAnswerInput, config?: ProviderConfig): Promise<SynthesizeAnswerResult> {
  const { promise: usage, resolve: resolveUsage } = createDeferred<TokenUsage>();
  const result = await runWithFallback(async () => {
    const openai = await getOpenAIClient(config);
    const stream = await openai.chat.completions.create({
      model: getRetrievalModel(config),
      max_completion_tokens: 1024,
      reasoning_effort: "low",
      stream: true,
      stream_options: { include_usage: true },
      messages: [
        { role: "system", content: input.citationInstructions ?? DEFAULT_CITATION_INSTRUCTIONS },
        { role: "user", content: `${input.context}\n\nQuestion: ${input.question}` }
      ]
    });
    return textDeltasFrom(stream, resolveUsage);
  }, isOpenAIError);

  if (!result.ok) {
    return result;
  }
  return { ok: true, stream: result.value, usage };
}

export async function generateDocsSynthesis(input: GenerateDocsSynthesisInput, config?: ProviderConfig): Promise<GenerateDocsSynthesisResult> {
  const result = await runWithFallback(async () => {
    const openai = await getOpenAIClient(config);
    const response = await openai.chat.completions.create({
      model: getDocsGenerationModel(config),
      max_completion_tokens: 4096,
      reasoning_effort: "high",
      messages: [{ role: "user", content: `${input.prompt}\n\nContext:\n${input.context}` }]
    });

    const text = response.choices[0]?.message?.content;
    if (!text) {
      throw new Error("OpenAI response contained no text");
    }
    const usage: TokenUsage = {
      inputTokens: response.usage?.prompt_tokens ?? 0,
      outputTokens: response.usage?.completion_tokens ?? 0
    };
    return { text, usage };
  }, isOpenAIError);

  if (!result.ok) {
    return result;
  }
  return { ok: true, text: result.value.text, usage: result.value.usage };
}
