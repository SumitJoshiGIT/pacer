import { afterEach, describe, expect, it, vi } from "vitest";

const lookup = vi.fn();
vi.mock("node:dns/promises", () => ({ lookup }));

const { assertSafeBaseUrl, isBlockedAddress } = await import("../safe-url.js");

afterEach(() => {
  vi.unstubAllEnvs();
  lookup.mockReset();
});

describe("isBlockedAddress", () => {
  it.each(["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "::", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "::ffff:a9fe:a9fe"])(
    "blocks %s",
    (ip) => expect(isBlockedAddress(ip)).toBe(true)
  );

  it.each(["8.8.8.8", "172.32.0.1", "172.15.255.255", "2606:4700::1111", "::ffff:8.8.8.8"])("allows %s", (ip) => expect(isBlockedAddress(ip)).toBe(false));
});

describe("assertSafeBaseUrl", () => {
  it("accepts a public https host", async () => {
    lookup.mockResolvedValue([{ address: "8.8.8.8" }]);
    await expect(assertSafeBaseUrl("https://ollama.example.com/v1")).resolves.toBeUndefined();
  });

  it.each([
    ["http://ollama.example.com", "https"],
    ["https://user:pw@ollama.example.com", "credentials"],
    ["not a url", "valid URL"],
    ["https://169.254.169.254/latest", "public address"],
    ["https://[::1]/", "public address"]
  ])("rejects %s", async (url, message) => {
    await expect(assertSafeBaseUrl(url)).rejects.toThrow(message);
  });

  it("rejects a public-looking name that resolves inward, if any record does", async () => {
    lookup.mockResolvedValue([{ address: "8.8.8.8" }, { address: "10.0.0.5" }]);
    await expect(assertSafeBaseUrl("https://sneaky.example.com")).rejects.toThrow("public address");
  });

  it("rejects a host that doesn't resolve", async () => {
    lookup.mockRejectedValue(new Error("ENOTFOUND"));
    await expect(assertSafeBaseUrl("https://nope.example.com")).rejects.toThrow("resolved");
  });

  it("allows a local Ollama only with the explicit dev flag", async () => {
    vi.stubEnv("LLM_ALLOW_PRIVATE_URLS", "true");
    await expect(assertSafeBaseUrl("http://localhost:11434")).resolves.toBeUndefined();
    await expect(assertSafeBaseUrl("nonsense")).rejects.toThrow("valid URL");
  });
});
