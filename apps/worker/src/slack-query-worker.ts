import { Worker } from "bullmq";
import { Redis } from "ioredis";
import { QUEUE_NAMES, type SlackQueryJob } from "@pacer/shared";
import { processSlackQueryEvent } from "./processors/slack-query.js";
import { DeadLetterQueue } from "./pipeline/dead-letter.js";
import { PostgresIdempotencyStore } from "./pipeline/idempotency.js";
import { pool } from "./pipeline/pool.js";
import type { WorkerConfig } from "./config.js";

/**
 * Separate queue/worker from ingestion (same "don't block the hot path"
 * shape docs-generation-worker.ts already uses) — idempotency is already
 * claimed in apps/api's SlackWebhookController before a job ever reaches
 * here (ingestion_idempotency, source='slack'), so this worker doesn't need
 * its own hasProcessed() dedup check the way the ingestion worker does.
 *
 * It does still need to call markProcessed(): SlackService.claimEvent's
 * ON CONFLICT ... WHERE status <> 'done' only actually blocks a re-delivery
 * once this row transitions out of 'processing' — without this call it
 * never does, so every Slack retry of an already-answered event would be
 * re-claimed and re-enqueued (harmless while BullMQ's own jobId dedup still
 * has the original job on hand, a real duplicate re-process once it's aged
 * out past removeOnComplete).
 */
export function createSlackQueryWorker(config: WorkerConfig): Worker<SlackQueryJob> {
  const connection = new Redis(config.redisUrl, {
    maxRetriesPerRequest: null
  });

  const idempotency = new PostgresIdempotencyStore(pool);

  const worker = new Worker<SlackQueryJob>(
    QUEUE_NAMES.slackQuery,
    async (job) => {
      await processSlackQueryEvent(job.data);
      await idempotency.markProcessed(job.data.eventId);
    },
    { connection, concurrency: config.concurrency }
  );

  const deadLetter = new DeadLetterQueue(connection, QUEUE_NAMES.slackQueryDlq);

  worker.on("failed", (job, error) => {
    console.error("[worker][slack] job failed", { id: job?.id, error });
    if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;
    void deadLetter.push(job.data, error).catch((dlqError) => {
      console.error("[worker][slack] failed to write to dead-letter queue", { id: job.id, dlqError });
    });
  });

  return worker;
}
