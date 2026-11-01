import type { SUPPORTED_PROVIDERS, assertSafeBaseUrl } from '@pacer/shared';

export const SHARED_LLM_CATALOG = Symbol('SHARED_LLM_CATALOG');

export interface SharedLlmCatalogGateway {
  supportedProviders: typeof SUPPORTED_PROVIDERS;
  assertSafeBaseUrl: typeof assertSafeBaseUrl;
}

/**
 * Same DI-seam pattern as ../common/shared-crypto.provider.ts and
 * ../retrieval/shared-llm.provider.ts, for the same CJS/ESM reason —
 * SUPPORTED_PROVIDERS is a real value export of the ESM-only
 * @pacer/shared package, not just a type, so it needs the dynamic
 * import() gateway too.
 */
export async function createSharedLlmCatalogGateway(): Promise<SharedLlmCatalogGateway> {
  const shared = await import('@pacer/shared');
  return { supportedProviders: shared.SUPPORTED_PROVIDERS, assertSafeBaseUrl: shared.assertSafeBaseUrl };
}
