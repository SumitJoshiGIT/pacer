import { Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { LlmConfigService } from '../llm-config/llm-config.service';
import { PaymentRequiredException } from '../common/payment-required.exception';
import { SHARED_BILLING, type SharedBillingGateway } from '../billing/shared-billing.provider';
import { QueryRequestDto } from './dto/query-request.dto';
import { RetrievedContext, SynthesizeOutcome } from './interfaces/retrieval.interface';
import { SHARED_LLM, type SharedLlmGateway } from './shared-llm.provider';

// Mirrors provider.ts's own env-var default when no per-org config is
// resolved — provider.ts doesn't export resolveProvider() itself, and this
// is only used for the token_usage_events.provider label (an analytics/
// display field, not the actual dispatch decision, which still happens
// correctly inside synthesizeAnswer() regardless of this constant).
const DEFAULT_RETRIEVAL_PROVIDER = 'gemini';

/**
 * Thin NestJS wrapper: resolves projectId -> repositoryId (a 404-on-missing-
 * repo concern that's specific to this HTTP boundary, so it stays here, not
 * in the shared function), then delegates the actual pgvector search + graph
 * traversal + merge/rank to packages/shared/src/retrieval/retrieve-context.ts
 * — the same logic apps/worker's Slack-query processor calls directly (no
 * NestJS DI there), rather than duplicating it or having the worker make an
 * internal HTTP call back to this API.
 */
@Injectable()
export class RetrievalService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(SHARED_LLM) private readonly shared: SharedLlmGateway,
    @Inject(SHARED_BILLING) private readonly billing: SharedBillingGateway,
    private readonly llmConfigService: LlmConfigService
  ) {}

  private async requireRepositoryId(projectId: string): Promise<string> {
    const result = await this.pool.query<{ id: string }>(`SELECT id FROM repositories WHERE project_id = $1`, [
      projectId
    ]);
    if (result.rows.length === 0) {
      throw new NotFoundException('No repository connected to this project');
    }
    return result.rows[0].id;
  }

  async retrieveContext(question: string, projectId: string, pinnedCitationIds?: string[]): Promise<RetrievedContext> {
    const repositoryId = await this.requireRepositoryId(projectId);
    return this.shared.retrieveContext(this.pool, question, repositoryId, pinnedCitationIds);
  }

  /**
   * The NFR-3.2 contract made concrete: on LLM failure, return the raw
   * retrieved context unsynthesized rather than failing the request. This
   * method is real (not a stub) and independently callable/testable —
   * it's what makes NFR-3.2 verifiable without retrieveContext() existing.
   *
   * projectId + userId resolve which BYOM instance answers this query —
   * an explicit `instanceId` (the chat picker) must be one the caller
   * (userId) currently has role-based access to in this project, else
   * LlmConfigService.resolveForProject throws Forbidden; omitted falls
   * back to the project's default instance; and undefined (no instance at
   * all) falls through to the operator's env-var default exactly as
   * before this feature existed.
   */
  async synthesize(
    question: string,
    context: RetrievedContext,
    projectId: string,
    userId: string,
    instanceId?: string
  ): Promise<SynthesizeOutcome> {
    // Resolved first: this rejects an instance the caller can't use, and only
    // a real instance of theirs may skip the platform quota.
    const config = await this.llmConfigService.resolveForProject(projectId, userId, instanceId);
    const quota = await this.billing.checkQuota(this.pool, projectId, config !== undefined);
    if (!quota.allowed) {
      throw new PaymentRequiredException(quota.reason);
    }

    const result = await this.shared.synthesizeAnswer({ question, context: context.text }, config);

    if (!result.ok) {
      return { synthesized: false, context: context.text, citations: context.citations };
    }

    return {
      synthesized: true,
      stream: result.stream,
      citations: context.citations,
      usage: result.usage,
      provider: config?.provider ?? DEFAULT_RETRIEVAL_PROVIDER
    };
  }

  async query(dto: QueryRequestDto, projectId: string, userId: string): Promise<SynthesizeOutcome> {
    const context = await this.retrieveContext(dto.question, projectId);
    return this.synthesize(dto.question, context, projectId, userId, dto.instanceId);
  }
}
