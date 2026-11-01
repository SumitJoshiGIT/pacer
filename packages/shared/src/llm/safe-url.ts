import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export class UnsafeBaseUrlError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UnsafeBaseUrlError";
  }
}

function ipv4ToNumber(ip: string): number {
  return ip.split(".").reduce((value, octet) => value * 256 + Number(octet), 0);
}

// [network, prefix length]
const BLOCKED_V4: [string, number][] = [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // includes the cloud metadata address
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4]
];

function isBlockedV4(ip: string): boolean {
  const value = ipv4ToNumber(ip);
  return BLOCKED_V4.some(([network, prefix]) => {
    const size = 2 ** (32 - prefix);
    return Math.floor(value / size) === Math.floor(ipv4ToNumber(network) / size);
  });
}

function isBlockedV6(ip: string): boolean {
  const address = ip.toLowerCase();
  const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isBlockedV4(mapped[1]);
  const mappedHex = address.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/);
  if (mappedHex) {
    const [high, low] = [parseInt(mappedHex[1], 16), parseInt(mappedHex[2], 16)];
    return isBlockedV4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  // Loopback, unspecified, unique-local (fc00::/7), link-local (fe80::/10), multicast.
  return address === "::1" || address === "::" || /^f[cd]/.test(address) || /^fe[89ab]/.test(address) || address.startsWith("ff");
}

export function isBlockedAddress(ip: string): boolean {
  return isIP(ip) === 6 ? isBlockedV6(ip) : isBlockedV4(ip);
}

/**
 * A user-supplied LLM endpoint is fetched from inside our network, with a
 * stored API key attached, so it must not be able to name anything internal.
 * Requires https and a public address for every record the host resolves to.
 *
 * Checked both when saved and before each call, since a hostname can change
 * what it resolves to. LLM_ALLOW_PRIVATE_URLS=true lifts this for local
 * development against a self-hosted Ollama; never set it in production.
 */
export async function assertSafeBaseUrl(baseUrl: string): Promise<void> {
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    throw new UnsafeBaseUrlError("Base URL is not a valid URL");
  }
  if (process.env.LLM_ALLOW_PRIVATE_URLS === "true") return;

  if (url.protocol !== "https:") {
    throw new UnsafeBaseUrlError("Base URL must use https");
  }
  if (url.username || url.password) {
    throw new UnsafeBaseUrlError("Base URL must not contain credentials");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [host] : (await lookup(host, { all: true }).catch(() => [])).map((record) => record.address);
  if (addresses.length === 0) {
    throw new UnsafeBaseUrlError("Base URL host could not be resolved");
  }
  if (addresses.some(isBlockedAddress)) {
    throw new UnsafeBaseUrlError("Base URL must point to a public address");
  }
}
