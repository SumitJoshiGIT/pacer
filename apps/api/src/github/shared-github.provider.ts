import type { getAppInstallation } from '@pacer/shared';

export const SHARED_GITHUB = Symbol('SHARED_GITHUB');

export interface SharedGithubGateway {
  getAppInstallation: typeof getAppInstallation;
}

// Same DI seam as retrieval/shared-llm.provider.ts: apps/api is CommonJS and
// @pacer/shared is pure ESM, so it can only be reached by dynamic import.
export async function createSharedGithubGateway(): Promise<SharedGithubGateway> {
  const shared = await import('@pacer/shared');
  return { getAppInstallation: shared.getAppInstallation };
}
