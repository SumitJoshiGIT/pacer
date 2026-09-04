import { Module } from '@nestjs/common';
import { LeaderController } from './leader.controller';
import { LeaderService } from './leader.service';
import { RetrievalModule } from '../retrieval/retrieval.module';
import { NotificationModule } from '../notification/notification.module';
import { SlackModule } from '../slack/slack.module';
import { TaskModule } from '../task/task.module';

// RoleService and PG_POOL aren't imported here — both are @Global()
// (RoleModule, DatabaseModule), same as every other module in this app.
// RetrievalModule is imported for SHARED_BILLING too, not just
// RetrievalService — it re-exports BillingModule, which is where that
// token is actually provided (billing/billing.module.ts).
@Module({
  imports: [RetrievalModule, NotificationModule, SlackModule, TaskModule],
  controllers: [LeaderController],
  providers: [LeaderService],
  exports: [LeaderService]
})
export class LeaderModule {}
