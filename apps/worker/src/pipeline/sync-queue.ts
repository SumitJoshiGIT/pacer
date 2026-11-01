import { QUEUE_NAMES, repositoryDiscussionsJobId, repositoryHistoryJobId, repositorySyncJobId, type RepositorySyncJob } from "@pacer/shared";
import { Queue } from "bullmq";
import { Redis } from "ioredis";

export const repositorySyncJobOptions = {
  attempts: 5,
  backoff: { type: "exponential", delay: 30_000 },
  // Removed at either outcome, because a retained job would hold its jobId and
  // silently swallow every later enqueue for that repo.
  removeOnComplete: true,
  removeOnFail: true
} as const;

let queue: Queue<RepositorySyncJob> | undefined;

function getQueue(): Queue<RepositorySyncJob> {
  queue ??= new Queue<RepositorySyncJob>(QUEUE_NAMES.repositorySync, {
    connection: new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", { maxRetriesPerRequest: null })
  });
  return queue;
}

export async function enqueueRepositorySync(repositoryId: string, reason: RepositorySyncJob["reason"]): Promise<void> {
  await getQueue().add("sync", { repositoryId, reason }, { ...repositorySyncJobOptions, jobId: repositorySyncJobId(repositoryId) });
}

// Same jobId rule as syncs: one live job per repo, however many syncs ask.
export async function enqueueRepositoryHistory(repositoryId: string): Promise<void> {
  await getQueue().add("history", { repositoryId, reason: "sweep" }, { ...repositorySyncJobOptions, jobId: repositoryHistoryJobId(repositoryId) });
}

export async function enqueueRepositoryDiscussions(repositoryId: string): Promise<void> {
  await getQueue().add("discussions", { repositoryId, reason: "sweep" }, { ...repositorySyncJobOptions, jobId: repositoryDiscussionsJobId(repositoryId) });
}
