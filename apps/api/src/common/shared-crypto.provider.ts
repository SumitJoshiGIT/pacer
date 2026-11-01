import type { decrypt, encrypt } from '@pacer/shared';

export const SHARED_CRYPTO = Symbol('SHARED_CRYPTO');

export interface SharedCryptoGateway {
  encrypt: typeof encrypt;
  decrypt: typeof decrypt;
}

/** Same DI-seam pattern as retrieval/shared-llm.provider.ts and graph/shared-ownership.provider.ts, for the same CJS/ESM reason. */
export async function createSharedCryptoGateway(): Promise<SharedCryptoGateway> {
  const shared = await import('@pacer/shared');
  return { encrypt: shared.encrypt, decrypt: shared.decrypt };
}
