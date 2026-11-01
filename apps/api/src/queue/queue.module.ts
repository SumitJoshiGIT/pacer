import { Global, Module } from '@nestjs/common';
import { createIngestionQueue } from './ingestion-queue';
import { createRepositorySyncQueue } from './repository-sync-queue';
import { createSlackQueryQueue } from './slack-query-queue';

export const INGESTION_QUEUE = Symbol('INGESTION_QUEUE');
export const SLACK_QUERY_QUEUE = Symbol('SLACK_QUERY_QUEUE');
export const REPOSITORY_SYNC_QUEUE = Symbol('REPOSITORY_SYNC_QUEUE');

@Global()
@Module({
  providers: [
    { provide: INGESTION_QUEUE, useFactory: createIngestionQueue },
    { provide: SLACK_QUERY_QUEUE, useFactory: createSlackQueryQueue },
    { provide: REPOSITORY_SYNC_QUEUE, useFactory: createRepositorySyncQueue }
  ],
  exports: [INGESTION_QUEUE, SLACK_QUERY_QUEUE, REPOSITORY_SYNC_QUEUE]
})
export class QueueModule {}
