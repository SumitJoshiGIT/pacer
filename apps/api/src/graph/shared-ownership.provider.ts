import type { foldChurn, foldDirectoryOwnership, foldFileTree, foldImpact, foldOwnership, foldProjectOwnership } from '@pacer/shared';

export const SHARED_OWNERSHIP = Symbol('SHARED_OWNERSHIP');

export interface SharedOwnershipGateway {
  foldFileTree: typeof foldFileTree;
  foldOwnership: typeof foldOwnership;
  foldDirectoryOwnership: typeof foldDirectoryOwnership;
  foldProjectOwnership: typeof foldProjectOwnership;
  foldChurn: typeof foldChurn;
  foldImpact: typeof foldImpact;
}

/**
 * Same DI-seam pattern as retrieval/shared-llm.provider.ts, for the same
 * reason: apps/api compiles to CommonJS, @pacer/shared is pure ESM, a
 * static import throws ERR_REQUIRE_ESM at load time. foldOwnership() itself
 * is a plain synchronous function once resolved — only obtaining the
 * reference to it needs the dynamic import().
 */
export async function createSharedOwnershipGateway(): Promise<SharedOwnershipGateway> {
  const shared = await import('@pacer/shared');
  return {
    foldFileTree: shared.foldFileTree,
    foldOwnership: shared.foldOwnership,
    foldDirectoryOwnership: shared.foldDirectoryOwnership,
    foldProjectOwnership: shared.foldProjectOwnership,
    foldChurn: shared.foldChurn,
    foldImpact: shared.foldImpact,
  };
}
