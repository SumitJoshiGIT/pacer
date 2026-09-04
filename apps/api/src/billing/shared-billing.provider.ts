import type { checkQuota, recordUsage, loadBillingState } from '@aetherintel/shared';

export const SHARED_BILLING = Symbol('SHARED_BILLING');

export interface SharedBillingGateway {
  checkQuota: typeof checkQuota;
  recordUsage: typeof recordUsage;
  loadBillingState: typeof loadBillingState;
}

/**
 * Same DI-seam pattern as retrieval/shared-llm.provider.ts and
 * graph/shared-ownership.provider.ts, for the same CJS/ESM reason.
 * checkQuota/recordUsage/loadBillingState are the plain Pool-taking
 * functions apps/worker's processors also call directly (no DI there) —
 * this gateway is what lets apps/api's NestJS services reach the exact
 * same implementation instead of duplicating the metering SQL.
 */
export async function createSharedBillingGateway(): Promise<SharedBillingGateway> {
  const shared = await import('@aetherintel/shared');
  return { checkQuota: shared.checkQuota, recordUsage: shared.recordUsage, loadBillingState: shared.loadBillingState };
}
