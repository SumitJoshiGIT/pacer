import { Body, Controller, Delete, Get, Inject, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
import type { Response } from 'express';
import type { Pool } from 'pg';
import { JwtAuthGuard, requireUserId, type AuthenticatedRequest } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/authorization/permissions.guard';
import { RequirePermission } from '../common/authorization/permissions.decorator';
import { PG_POOL } from '../database/database.module';
import { SHARED_BILLING, type SharedBillingGateway } from '../billing/shared-billing.provider';
import { SkipTransform } from '../utils/transform.interceptor';
import { streamSynthesizeOutcome } from '../utils/sse';
import { raceWithTimeout } from '../utils/race-with-timeout';
import { RetrievalService } from '../retrieval/retrieval.service';
import { SynthesizeOutcome } from '../retrieval/interfaces/retrieval.interface';
import { ConversationService } from './conversation.service';
import { PostMessageDto } from './dto/post-message.dto';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermission('project:read', 'project')
@Controller('projects/:projectId/conversations')
export class ConversationController {
  constructor(
    private readonly conversationService: ConversationService,
    private readonly retrievalService: RetrievalService,
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(SHARED_BILLING) private readonly billing: SharedBillingGateway
  ) {}

  @Get()
  findAll(@Param('projectId') projectId: string, @Req() req: AuthenticatedRequest) {
    return this.conversationService.listForProject(projectId, requireUserId(req));
  }

  @Post()
  create(@Param('projectId') projectId: string, @Req() req: AuthenticatedRequest) {
    return this.conversationService.create(projectId, requireUserId(req));
  }

  @Get(':conversationId')
  getDetail(@Param('conversationId') conversationId: string, @Req() req: AuthenticatedRequest) {
    return this.conversationService.getDetail(conversationId, requireUserId(req));
  }

  @Delete(':conversationId')
  async remove(@Param('conversationId') conversationId: string, @Req() req: AuthenticatedRequest) {
    await this.conversationService.remove(conversationId, requireUserId(req));
    return { deleted: true };
  }

  // Same manual SSE approach as RetrievalController, same reason (@Sse()
  // hardcodes GET, this needs a POST body) — and the exact same wire
  // framing via the shared streamSynthesizeOutcome helper, so one frontend
  // parser handles both endpoints.
  @Post(':conversationId/messages')
  @SkipTransform()
  async postMessage(
    @Param('projectId') projectId: string,
    @Param('conversationId') conversationId: string,
    @Body() dto: PostMessageDto,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response
  ): Promise<void> {
    const userId = requireUserId(req);
    // Resolved (and the user message persisted) before any SSE header is
    // sent — a NotFoundException (unowned/missing conversation, or no
    // repository connected) falls through to Nest's normal exception
    // filter as a regular JSON error, same reasoning as RetrievalController.
    const { retrievedContext, historyAugmentedQuestion } = await this.conversationService.prepareTurn(
      conversationId,
      projectId,
      userId,
      dto.content,
      dto.pinnedCitationIds
    );
    const outcome = await this.retrievalService.synthesize(
      historyAugmentedQuestion,
      retrievedContext,
      projectId,
      userId,
      dto.instanceId
    );

    const streamed = await streamSynthesizeOutcome(res, outcome);
    await this.conversationService.recordAssistantReply(conversationId, streamed.text, streamed.citations, streamed.synthesized);
    await this.recordUsageIfSynthesized(outcome, projectId);
  }

  // Same shape as RetrievalController's own helper — see its comment for
  // why outcome.usage is raced against a timeout rather than awaited
  // unconditionally.
  private async recordUsageIfSynthesized(outcome: SynthesizeOutcome, projectId: string): Promise<void> {
    if (!outcome.synthesized) {
      return;
    }
    try {
      const usage = await raceWithTimeout(outcome.usage, 5000);
      if (!usage) {
        return;
      }
      await this.billing.recordUsage(this.pool, {
        projectId,
        provider: outcome.provider,
        inputTokens: usage.inputTokens,
        outputTokens: usage.outputTokens
      });
    } catch (err) {
      console.warn('[conversation] failed to record token usage', err);
    }
  }
}
