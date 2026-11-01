import { Queue } from 'bullmq';
import type { RepositorySyncJob } from '@pacer/shared';
import { createRedisConnection } from './redis-connection';

// Matches QUEUE_NAMES.repositorySync; see ingestion-queue.ts for why this
// can't be imported as a runtime value from @pacer/shared.
const REPOSITORY_SYNC_QUEUE_NAME = 'repository-sync';

export function createRepositorySyncQueue(): Queue<RepositorySyncJob> {
  return new Queue<RepositorySyncJob>(REPOSITORY_SYNC_QUEUE_NAME, {
    connection: createRedisConnection(),
    defaultJobOptions: {
      attempts: 5,
      backoff: { type: 'exponential', delay: 30_000 },
      // Removed at either outcome: a retained job would keep holding its
      // jobId and silently swallow later requests for that repo.
      removeOnComplete: true,
      removeOnFail: true
    }
  });
}
