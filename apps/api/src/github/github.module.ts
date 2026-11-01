import { Module } from '@nestjs/common';
import { GithubIntegrationController } from './github-integration.controller';
import { GithubWebhookController } from './github-webhook.controller';
import { GithubService } from './github.service';

import { SHARED_GITHUB, createSharedGithubGateway } from './shared-github.provider';

@Module({
  controllers: [GithubIntegrationController, GithubWebhookController],
  providers: [GithubService, { provide: SHARED_GITHUB, useFactory: createSharedGithubGateway }],
})
export class GithubModule {}
