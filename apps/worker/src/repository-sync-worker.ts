import { GithubApiError, QUEUE_NAMES, type RepositorySyncJob } from "@pacer/shared";
import { DelayedError, type Job, Queue, UnrecoverableError, Worker } from "bullmq";
import { Redis } from "ioredis";
import type { WorkerConfig } from "./config.js";
import { pool } from "./pipeline/pool.js";
import { enqueueRepositoryDiscussions, enqueueRepositoryHistory, enqueueRepositorySync } from "./pipeline/sync-queue.js";
import { DiscussionSyncer } from "./processors/discussion-sync.js";
import { RepositorySyncer } from "./processors/repository-sync.js";

const SWEEP_INTERVAL_MS = 15 * 60 * 1000;
const SWEEP_SCHEDULER_ID = "repository-sweep";
// A sync's API calls and parsing can run for minutes between lock renewals on
// a busy event loop; a stalled-job retry would only waste the work.
const LOCK_DURATION_MS = 5 * 60 * 1000;
const RATE_LIMIT_MARGIN_MS = 5_000;

export type SyncJobName = "sync" | "history" | "discussions" | "sweep";

/** Every repository not switched off gets a look, including ones in 'error'. */
export async function sweepRepositories(): Promise<number> {
  const result = await pool.query<{ id: string }>(`SELECT id FROM repositories WHERE state <> 'disabled'`);
  for (const { id } of result.rows) await enqueueRepositorySync(id, "sweep");
  return result.rows.length;
}

async function processJob(syncer: RepositorySyncer, discussions: DiscussionSyncer, job: Job<RepositorySyncJob>): Promise<void> {
  const { repositoryId } = job.data;
  switch (job.name as SyncJobName) {
    case "sync": {
      const outcome = await syncer.sync(repositoryId);
      console.log("[worker][sync] finished", { repositoryId, reason: job.data.reason, outcome });
      if (outcome === "disabled" || outcome === "empty") return;
      // Slow follow-up work runs as its own jobs: the tree is usable first, and
      // a rate limit there doesn't hold up the next sync.
      if (await syncer.needsHistory(repositoryId)) await enqueueRepositoryHistory(repositoryId);
      await enqueueRepositoryDiscussions(repositoryId);
      return;
    }
    case "history":
      console.log("[worker][sync] history walk finished", { repositoryId, outcome: await syncer.walkHistory(repositoryId) });
      return;
    case "discussions":
      console.log("[worker][sync] discussions finished", { repositoryId, outcome: await discussions.sync(repositoryId) });
      return;
    case "sweep":
      console.log("[worker][sync] sweep enqueued", { repositories: await sweepRepositories() });
      return;
    default:
      throw new UnrecoverableError(`Unknown repository-sync job: ${job.name}`);
  }
}

export function createRepositorySyncWorker(config: WorkerConfig): { worker: Worker<RepositorySyncJob>; close: () => Promise<void> } {
  const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  const syncer = new RepositorySyncer(pool);
  const discussions = new DiscussionSyncer(pool);

  const worker = new Worker<RepositorySyncJob>(
    QUEUE_NAMES.repositorySync,
    async (job, token) => {
      try {
        await processJob(syncer, discussions, job);
      } catch (err) {
        if (err instanceof GithubApiError && err.isRateLimited) {
          // Waiting isn't a failure, so it doesn't spend a retry. Work done so
          // far is durable or recomputed; the job resumes from there.
          await job.moveToDelayed(Date.now() + err.retryAfterMs! + RATE_LIMIT_MARGIN_MS, token);
          throw new DelayedError();
        }
        if (err instanceof GithubApiError && (err.status === 401 || err.status === 404)) {
          // The repo is gone or the app lost access. Retrying now won't help;
          // the next sweep will notice if access comes back.
          throw new UnrecoverableError(err.message);
        }
        throw err;
      }
    },
    { connection, concurrency: config.syncConcurrency, lockDuration: LOCK_DURATION_MS }
  );

  worker.on("failed", (job, error) => {
    if (!job || job.name === "sweep") return;
    const finalAttempt = job.attemptsMade >= (job.opts.attempts ?? 1) || error instanceof UnrecoverableError;
    if (!finalAttempt) return;
    console.error("[worker][sync] gave up", { name: job.name, repositoryId: job.data.repositoryId, error: error.message });
    void syncer.recordFailure(job.data.repositoryId, error.message).catch((dbError) => {
      console.error("[worker][sync] failed to record sync error", { dbError });
    });
  });

  const schedulerQueue = new Queue(QUEUE_NAMES.repositorySync, { connection });
  // upsertJobScheduler's first run isn't guaranteed on a restart, and a restart
  // is exactly when a catch-up matters, hence the explicit one.
  void schedulerQueue
    .upsertJobScheduler(SWEEP_SCHEDULER_ID, { every: SWEEP_INTERVAL_MS }, { name: "sweep", data: {}, opts: { removeOnComplete: true, removeOnFail: true } })
    .then(() => schedulerQueue.add("sweep", {}, { removeOnComplete: true, removeOnFail: true }))
    .catch((err) => console.error("[worker][sync] failed to schedule sweep", err));

  return {
    worker,
    close: async () => {
      await worker.close();
      await schedulerQueue.close();
    }
  };
}
