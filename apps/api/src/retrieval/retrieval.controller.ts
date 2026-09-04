import { Body, Controller, Inject, Param, Post, Req, Res, UseGuards } from '@nestjs/common';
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
import { QueryRequestDto } from './dto/query-request.dto';
import { SynthesizeOutcome } from './interfaces/retrieval.interface';
import { RetrievalService } from './retrieval.service';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('projects/:projectId/query')
export class RetrievalController {
  constructor(
    private readonly retrievalService: RetrievalService,
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(SHARED_BILLING) private readonly billing: SharedBillingGateway
  ) {}

  // @Sse() can't be used here — it hardcodes GET internally, and this route
  // needs a POST body (question, up to 2000 chars). Streamed by hand instead,
  // same @Res() + manual-writes approach the service's own KNOWN LIMITATION
  // comment already named as the alternative to Nest's SSE sugar.
  @RequirePermission('project:read', 'project')
  @Post()
  @SkipTransform()
  async query(
    @Param('projectId') projectId: string,
    @Body() dto: QueryRequestDto,
    @Req() req: AuthenticatedRequest,
    @Res() res: Response
  ): Promise<void> {
    // Resolved before any header is sent — a NotFoundException (no
    // repository connected), a PaymentRequiredException (quota exhausted),
    // a ForbiddenException (dto.instanceId picked but not granted to this
    // caller in this project), or any other upfront failure (e.g. no LLM
    // provider key configured) falls through to Nest's normal exception
    // filter and comes back as a regular JSON error response, same as
    // every other endpoint. Only a failure *after* streaming has started
    // needs the manual SSE 'error' framing below, since headers are
    // already committed by then and a normal HTTP error response is no
    // longer possible.
    const outcome = await this.retrievalService.query(dto, projectId, requireUserId(req));
    await streamSynthesizeOutcome(res, outcome);
    await this.recordUsageIfSynthesized(outcome, projectId);
  }

  // Awaits outcome.usage only after the stream has already been fully
  // drained by streamSynthesizeOutcome above — that's what makes the
  // promise resolve (see shared.ts's own doc comment). raceWithTimeout
  // guards a never-resolving usage promise (a stream abandoned mid-way
  // after a provider failure, a real and expected case, not hypothetical)
  // from hanging this request forever; a DB error from recordUsage itself
  // is swallowed too, so a metering gap on a rare path never crashes an
  // otherwise-successful request.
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
      console.warn('[retrieval] failed to record token usage', err);
    }
  }
}
