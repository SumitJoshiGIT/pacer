import { randomUUID } from "node:crypto";
import { GithubApiError } from "@pacer/shared";
import { DelayedError, Queue, UnrecoverableError, Worker } from "bullmq";
import { Redis } from "ioredis";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { repositorySyncJobOptions } from "../pipeline/sync-queue.js";

// Pins the BullMQ behaviour the design rests on, against real Redis. This
// mirrors repository-sync-worker.ts's error handling rather than importing it,
// because that module binds to the process-wide pool.
const REDIS_URL = process.env.TEST_REDIS_URL;

describe.skipIf(!REDIS_URL)("repository sync queue semantics", () => {
  let connection: Redis;
  let queue: Queue;
  let worker: Worker | undefined;
  const name = `test-sync-${randomUUID()}`;

  beforeEach(() => {
    connection = new Redis(REDIS_URL!, { maxRetriesPerRequest: null });
    queue = new Queue(name, { connection });
  });
  afterEach(async () => {
    await worker?.close();
    await queue.obliterate({ force: true });
    await queue.close();
    connection.disconnect();
  });

  const add = (id: string) => queue.add("sync", {}, { ...repositorySyncJobOptions, jobId: id });
  const until = async (done: () => boolean) => {
    for (let i = 0; i < 200 && !done(); i++) await new Promise((resolve) => setTimeout(resolve, 25));
    expect(done()).toBe(true);
  };

  it("collapses a burst of enqueues into one job", async () => {
    await Promise.all(Array.from({ length: 10 }, () => add("sync-repo")));
    expect(await queue.getWaitingCount()).toBe(1);
  });

  it("frees the jobId after success, so the next push isn't swallowed", async () => {
    let runs = 0;
    worker = new Worker(name, async () => void runs++, { connection });
    await add("sync-repo");
    await until(() => runs === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await add("sync-repo");
    await until(() => runs === 2);
  });

  it("frees the jobId after a permanent failure, so the sweep can retry", async () => {
    let runs = 0;
    worker = new Worker(
      name,
      async (): Promise<void> => {
        runs++;
        throw new UnrecoverableError("gone");
      },
      { connection }
    );
    await add("sync-repo");
    await until(() => runs === 1);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await add("sync-repo");
    await until(() => runs === 2);
  });

  it("waits out a rate limit without spending a retry", async () => {
    const attemptsSeen: number[] = [];
    worker = new Worker(
      name,
      async (job, token) => {
        attemptsSeen.push(job.attemptsMade);
        if (attemptsSeen.length <= 3) {
          const err = new GithubApiError(429, "url", "limited", 20);
          await job.moveToDelayed(Date.now() + err.retryAfterMs!, token);
          throw new DelayedError();
        }
      },
      { connection }
    );
    let failed = false;
    worker.on("failed", () => (failed = true));
    await queue.add("sync", {}, { attempts: 1, removeOnComplete: true, removeOnFail: true, jobId: "sync-repo" });
    await until(() => attemptsSeen.length === 4);
    expect(failed).toBe(false);
  });
});
