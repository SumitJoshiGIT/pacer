export interface WorkerConfig {
  redisUrl: string;
  concurrency: number;
  syncConcurrency: number;
}

export function loadWorkerConfig(env: NodeJS.ProcessEnv = process.env): WorkerConfig {
  return {
    redisUrl: env.REDIS_URL ?? "redis://localhost:6379",
    concurrency: Number(env.WORKER_CONCURRENCY ?? 5),
    // Low on purpose: syncs share one GitHub rate limit per installation.
    syncConcurrency: Number(env.SYNC_CONCURRENCY ?? 2)
  };
}
