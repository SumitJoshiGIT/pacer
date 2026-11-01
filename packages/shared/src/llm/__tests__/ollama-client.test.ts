import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { synthesizeAnswer, generateDocsSynthesis } from "../ollama-client.js";
import type { ProviderConfig } from "../provider.js";

function ndjsonStream(lines: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const line of lines) {
        controller.enqueue(encoder.encode(line + "\n"));
      }
      controller.close();
    }
  });
}

async function collect(stream: AsyncIterable<string>): Promise<string> {
  let out = "";
  for await (const chunk of stream) out += chunk;
  return out;
}

describe("ollama-client", () => {
  beforeEach(() => vi.stubEnv("LLM_ALLOW_PRIVATE_URLS", "true"));
  const config: ProviderConfig = { provider: "ollama", baseUrl: "http://localhost:11434", model: "llama3.1" };

  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("streams and concatenates NDJSON message chunks from /api/chat", async () => {
    const lines = [
      JSON.stringify({ message: { content: "Hello" }, done: false }),
      JSON.stringify({ message: { content: " world" }, done: false }),
      JSON.stringify({ message: { content: "" }, done: true })
    ];
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response(ndjsonStream(lines), { status: 200 })
    );

    const result = await synthesizeAnswer({ question: "hi", context: "ctx" }, config);

    expect(result.ok).toBe(true);
    if (result.ok) {
      await expect(collect(result.stream)).resolves.toBe("Hello world");
    }

    const [url, init] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("http://localhost:11434/api/chat");
    expect(JSON.parse(init.body).model).toBe("llama3.1");
    expect(JSON.parse(init.body).stream).toBe(true);
  });

  it("falls back to llm_unavailable on a non-ok response instead of throwing", async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response("model not found", { status: 404, statusText: "Not Found" })
    );

    const result = await synthesizeAnswer({ question: "hi", context: "ctx" }, config);

    expect(result).toEqual({ ok: false, reason: "llm_unavailable" });
  });

  it("falls back to llm_unavailable when the endpoint is unreachable", async () => {
    (fetch as ReturnType<typeof vi.fn>).mockRejectedValue(new TypeError("fetch failed"));

    const result = await synthesizeAnswer({ question: "hi", context: "ctx" }, config);

    expect(result).toEqual({ ok: false, reason: "llm_unavailable" });
  });

  it("sends an Authorization header only when an apiKey is configured", async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(new Response(ndjsonStream([]), { status: 200 }));

    await synthesizeAnswer({ question: "hi", context: "ctx" }, config);
    const [, initNoKey] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(initNoKey.headers.Authorization).toBeUndefined();

    (fetch as ReturnType<typeof vi.fn>).mockClear();
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(new Response(ndjsonStream([]), { status: 200 }));
    await synthesizeAnswer({ question: "hi", context: "ctx" }, { ...config, apiKey: "secret" });
    const [, initWithKey] = (fetch as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(initWithKey.headers.Authorization).toBe("Bearer secret");
  });

  it("generateDocsSynthesis returns non-streamed JSON content and usage", async () => {
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(
      new Response(
        JSON.stringify({ message: { content: "the docs" }, done: true, prompt_eval_count: 50, eval_count: 20 }),
        { status: 200 }
      )
    );

    const result = await generateDocsSynthesis({ prompt: "summarize", context: "ctx" }, config);

    expect(result).toEqual({ ok: true, text: "the docs", usage: { inputTokens: 50, outputTokens: 20 } });
  });

  it("resolves usage from prompt_eval_count/eval_count on the done chunk", async () => {
    const lines = [
      JSON.stringify({ message: { content: "Hello" }, done: false }),
      JSON.stringify({ message: { content: "" }, done: true, prompt_eval_count: 12, eval_count: 34 })
    ];
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(new Response(ndjsonStream(lines), { status: 200 }));

    const result = await synthesizeAnswer({ question: "hi", context: "ctx" }, config);

    expect(result.ok).toBe(true);
    if (result.ok) {
      await collect(result.stream);
      await expect(result.usage).resolves.toEqual({ inputTokens: 12, outputTokens: 34 });
    }
  });

  it("resolves usage as zeroed (not a throw) when the done chunk carries no token counts", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const lines = [JSON.stringify({ message: { content: "Hello" }, done: true })];
    (fetch as ReturnType<typeof vi.fn>).mockResolvedValue(new Response(ndjsonStream(lines), { status: 200 }));

    const result = await synthesizeAnswer({ question: "hi", context: "ctx" }, config);

    expect(result.ok).toBe(true);
    if (result.ok) {
      await collect(result.stream);
      await expect(result.usage).resolves.toEqual({ inputTokens: 0, outputTokens: 0 });
    }
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("stream completed with no prompt_eval_count"));
    warnSpy.mockRestore();
  });

  it("falls back to llm_unavailable when no baseUrl is configured at all", async () => {
    await expect(
      synthesizeAnswer({ question: "hi", context: "ctx" }, { provider: "ollama" })
    ).resolves.toEqual({ ok: false, reason: "llm_unavailable" });
  });
});
