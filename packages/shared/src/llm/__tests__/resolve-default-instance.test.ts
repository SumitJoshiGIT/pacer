import { beforeEach, describe, expect, it, vi } from "vitest";
import { randomBytes } from "node:crypto";
import { encrypt } from "../../crypto/encryption.js";
import { resolveDefaultProjectInstance } from "../resolve-default-instance.js";

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv("ENCRYPTION_KEY", randomBytes(32).toString("base64"));
});

function makePool(rows: unknown[]) {
  const query = vi.fn().mockResolvedValue({ rows });
  return { pool: { query }, query };
}

describe("resolveDefaultProjectInstance", () => {
  it("returns undefined when the project has no default instance set (or doesn't exist)", async () => {
    const { pool } = makePool([]);
    await expect(resolveDefaultProjectInstance(pool as never, "proj-1")).resolves.toBeUndefined();
  });

  it("resolves the default instance with no key when none is stored", async () => {
    const { pool } = makePool([{ provider: "ollama", model: "llama3.1", api_key_encrypted: null, base_url: "http://localhost:11434" }]);

    await expect(resolveDefaultProjectInstance(pool as never, "proj-1")).resolves.toEqual({
      provider: "ollama",
      model: "llama3.1",
      baseUrl: "http://localhost:11434",
      apiKey: undefined
    });
  });

  it("decrypts a stored API key", async () => {
    const { pool } = makePool([{ provider: "claude", model: null, api_key_encrypted: encrypt("sk-real"), base_url: null }]);

    const config = await resolveDefaultProjectInstance(pool as never, "proj-1");

    expect(config?.apiKey).toBe("sk-real");
    expect(config?.provider).toBe("claude");
  });

  it("joins on the project's default_llm_instance_id, scoped to the given project", async () => {
    const { pool, query } = makePool([]);
    await resolveDefaultProjectInstance(pool as never, "proj-1");

    expect(query).toHaveBeenCalledWith(expect.stringContaining("p.default_llm_instance_id"), ["proj-1"]);
  });
});
