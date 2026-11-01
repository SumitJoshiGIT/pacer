import type { TokenUsage } from '@pacer/shared';
import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import type { Pool } from 'pg';
import { PG_POOL } from '../database/database.module';
import { RoleService } from '../role/role.service';
import { RetrievalService } from '../retrieval/retrieval.service';
import { NotificationService } from '../notification/notification.service';
import { SlackService } from '../slack/slack.service';
import { TaskService } from '../task/task.service';
import { SHARED_BILLING, type SharedBillingGateway } from '../billing/shared-billing.provider';
import { raceWithTimeout } from '../utils/race-with-timeout';
import { CreateClarificationRequestDto } from './dto/create-clarification-request.dto';
import { ClarificationRequest, ClarificationStatus, LeaderInstanceSummary } from './interfaces/leader.interface';

interface ClarificationRow {
  id: string;
  project_id: string;
  leader_instance_id: string;
  target_instance_id: string | null;
  target_user_id: string | null;
  subject_task_id: string | null;
  question: string;
  status: ClarificationStatus;
  answer: string | null;
  created_at: string;
  answered_at: string | null;
}

function mapRow(row: ClarificationRow): ClarificationRequest {
  return {
    id: row.id,
    projectId: row.project_id,
    leaderInstanceId: row.leader_instance_id,
    targetInstanceId: row.target_instance_id,
    targetUserId: row.target_user_id,
    subjectTaskId: row.subject_task_id,
    question: row.question,
    status: row.status,
    answer: row.answer,
    createdAt: row.created_at,
    answeredAt: row.answered_at
  };
}

const CLARIFICATION_COLUMNS =
  'id, project_id, leader_instance_id, target_instance_id, target_user_id, subject_task_id, question, status, answer, created_at, answered_at';

/**
 * First implementation increment of docs Chapter 18's leader/follower
 * design — see that doc for the full trust-boundary reasoning this service
 * implements structurally (points 1-3 and 5 of "Trust boundary: containing
 * a corrupted follower"). Deliberately does NOT cover FR-6.3's full
 * relay/re-broadcast logic, FR-6.4's proactive at-risk-task flagging, or
 * point 4's conflict arbitration — all three need an autonomous/scheduled
 * trigger, which runs into the same constraint the follower-delivery path
 * below is built around: there is no system/service-account bypass in
 * LlmConfigService.resolveForProject, so every leader action here runs as a
 * real authenticated project member, not a background process.
 */
@Injectable()
export class LeaderService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(SHARED_BILLING) private readonly billing: SharedBillingGateway,
    private readonly roleService: RoleService,
    private readonly retrievalService: RetrievalService,
    private readonly notificationService: NotificationService,
    private readonly slackService: SlackService,
    private readonly taskService: TaskService
  ) {}

  private async getOrgId(projectId: string): Promise<string> {
    const result = await this.pool.query<{ org_id: string }>(`SELECT org_id FROM projects WHERE id = $1`, [projectId]);
    const orgId = result.rows[0]?.org_id;
    if (!orgId) {
      throw new NotFoundException('Project not found');
    }
    return orgId;
  }

  /** Same "must already hold a grant" validation LlmConfigService.setProjectDefault applies to default_llm_instance_id — a project can no more appoint an ungranted instance as leader than it can make one the chat default. */
  async setLeaderInstance(projectId: string, instanceId: string | null): Promise<LeaderInstanceSummary> {
    await this.getOrgId(projectId);

    if (instanceId) {
      const grantResult = await this.pool.query(
        `SELECT 1 FROM llm_instance_grants WHERE instance_id = $1 AND project_id = $2 LIMIT 1`,
        [instanceId, projectId]
      );
      if (grantResult.rows.length === 0) {
        throw new BadRequestException('Grant this instance to at least one role in this project before making it the leader');
      }
    }

    await this.pool.query(`UPDATE projects SET leader_llm_instance_id = $2, updated_at = now() WHERE id = $1`, [
      projectId,
      instanceId
    ]);
    return { projectId, leaderInstanceId: instanceId };
  }

  async getLeaderInstance(projectId: string): Promise<LeaderInstanceSummary> {
    const result = await this.pool.query<{ leader_llm_instance_id: string | null }>(
      `SELECT leader_llm_instance_id FROM projects WHERE id = $1`,
      [projectId]
    );
    if (result.rows.length === 0) {
      throw new NotFoundException('Project not found');
    }
    return { projectId, leaderInstanceId: result.rows[0].leader_llm_instance_id };
  }

  async listClarificationRequests(projectId: string, status?: ClarificationStatus): Promise<ClarificationRequest[]> {
    const result = status
      ? await this.pool.query<ClarificationRow>(
          `SELECT ${CLARIFICATION_COLUMNS} FROM leader_clarification_requests WHERE project_id = $1 AND status = $2 ORDER BY created_at DESC`,
          [projectId, status]
        )
      : await this.pool.query<ClarificationRow>(
          `SELECT ${CLARIFICATION_COLUMNS} FROM leader_clarification_requests WHERE project_id = $1 ORDER BY created_at DESC`,
          [projectId]
        );
    return result.rows.map(mapRow);
  }

  /**
   * Creates the request row, then delivers it immediately — to a follower
   * instance via the exact same authenticated synthesis path a human chat
   * message takes (RetrievalService.synthesize, pinned to targetInstanceId),
   * or to a human via an in-app notification plus a best-effort Slack DM.
   * `actingUserId` is the real, authenticated caller (from the JWT) — it's
   * what LlmConfigService.resolveForProject checks the target follower
   * grant against, so only someone who legitimately has access to both the
   * leader's project and the target follower can trigger this relay.
   */
  async createClarificationRequest(
    projectId: string,
    dto: CreateClarificationRequestDto,
    actingUserId: string
  ): Promise<ClarificationRequest> {
    const orgId = await this.getOrgId(projectId);

    const projectResult = await this.pool.query<{ leader_llm_instance_id: string | null }>(
      `SELECT leader_llm_instance_id FROM projects WHERE id = $1`,
      [projectId]
    );
    const leaderInstanceId = projectResult.rows[0]?.leader_llm_instance_id;
    if (!leaderInstanceId) {
      throw new BadRequestException('This project has no leader instance designated yet');
    }

    const hasInstanceTarget = Boolean(dto.targetInstanceId);
    const hasUserTarget = Boolean(dto.targetUserId);
    if (hasInstanceTarget === hasUserTarget) {
      throw new BadRequestException('Provide exactly one of targetInstanceId or targetUserId');
    }

    if (dto.subjectTaskId) {
      const task = await this.taskService.findOne(dto.subjectTaskId).catch(() => undefined);
      if (!task || task.projectId !== projectId) {
        throw new BadRequestException('subjectTaskId does not belong to this project');
      }
    }

    if (dto.targetInstanceId) {
      return this.deliverToFollowerInstance(projectId, leaderInstanceId, dto, actingUserId);
    }
    return this.deliverToHuman(projectId, orgId, leaderInstanceId, dto);
  }

  private async deliverToFollowerInstance(
    projectId: string,
    leaderInstanceId: string,
    dto: CreateClarificationRequestDto,
    actingUserId: string
  ): Promise<ClarificationRequest> {
    const targetInstanceId = dto.targetInstanceId!;
    const grantResult = await this.pool.query(
      `SELECT 1 FROM llm_instance_grants WHERE instance_id = $1 AND project_id = $2 LIMIT 1`,
      [targetInstanceId, projectId]
    );
    if (grantResult.rows.length === 0) {
      throw new BadRequestException('targetInstanceId is not a follower of this project (no grant on it)');
    }

    const insertResult = await this.pool.query<ClarificationRow>(
      `INSERT INTO leader_clarification_requests (project_id, leader_instance_id, target_instance_id, subject_task_id, question)
       VALUES ($1, $2, $3, $4, $5) RETURNING ${CLARIFICATION_COLUMNS}`,
      [projectId, leaderInstanceId, targetInstanceId, dto.subjectTaskId ?? null, dto.question]
    );
    const row = insertResult.rows[0];

    // No retrieved context: this is coordination between instances, not
    // codebase Q&A. The system prompt says to answer only from context, so the
    // context has to say this one is about the question itself, or the
    // follower just declines.
    const context = {
      text: 'This is a direct coordination question from another AI instance on this project. No repository context applies; answer it directly.',
      citations: [],
    };

    let answer = '';
    let usage: Promise<TokenUsage>;
    let provider: string;
    try {
      const outcome = await this.retrievalService.synthesize(dto.question, context, projectId, actingUserId, targetInstanceId);
      if (!outcome.synthesized) {
        throw new BadRequestException('The target follower instance is not available right now (no provider configured or reachable)');
      }
      for await (const chunk of outcome.stream) {
        answer += chunk;
      }
      usage = outcome.usage;
      provider = outcome.provider;
    } catch (err) {
      // Otherwise the row stays 'pending' forever, waiting on nobody.
      await this.pool.query(`UPDATE leader_clarification_requests SET status = 'expired' WHERE id = $1`, [row.id]);
      throw err;
    }

    // Same best-effort, never-block-the-request usage recording as
    // RetrievalController.recordUsageIfSynthesized — a metering gap on this
    // rare path shouldn't fail an otherwise-successful clarification.
    try {
      const resolved = await raceWithTimeout(usage, 5000);
      if (resolved) {
        await this.billing.recordUsage(this.pool, {
          projectId,
          provider,
          inputTokens: resolved.inputTokens,
          outputTokens: resolved.outputTokens
        });
      }
    } catch (err) {
      console.warn('[leader] failed to record token usage', err);
    }

    const updateResult = await this.pool.query<ClarificationRow>(
      `UPDATE leader_clarification_requests SET status = 'answered', answer = $2, answered_at = now()
       WHERE id = $1 RETURNING ${CLARIFICATION_COLUMNS}`,
      [row.id, answer]
    );
    return mapRow(updateResult.rows[0]);
  }

  private async deliverToHuman(
    projectId: string,
    orgId: string,
    leaderInstanceId: string,
    dto: CreateClarificationRequestDto
  ): Promise<ClarificationRequest> {
    const targetUserId = dto.targetUserId!;
    const roleIds = await this.roleService.getEffectiveRoleIds(targetUserId, { orgId, projectId });
    if (roleIds.size === 0) {
      throw new BadRequestException('targetUserId has no access to this project');
    }

    const insertResult = await this.pool.query<ClarificationRow>(
      `INSERT INTO leader_clarification_requests (project_id, leader_instance_id, target_user_id, subject_task_id, question)
       VALUES ($1, $2, $3, $4, $5) RETURNING ${CLARIFICATION_COLUMNS}`,
      [projectId, leaderInstanceId, targetUserId, dto.subjectTaskId ?? null, dto.question]
    );

    await this.notificationService.create({
      orgId,
      userId: targetUserId,
      type: 'leader_clarification',
      title: 'Leader clarification request',
      message: dto.question
    });

    // Best-effort — sendDirectMessage never throws, and its result isn't
    // load-bearing here: the notification row above is the source of
    // truth regardless of whether Slack delivery actually reached anyone.
    const slackResult = await this.slackService.sendDirectMessage(
      orgId,
      targetUserId,
      `Your project leader is asking: ${dto.question}\n\nReply in Pacer to answer.`
    );
    if (!slackResult.ok) {
      console.log('[leader] Slack DM not delivered (no linked identity or no Slack installation) — in-app notification still sent', {
        projectId,
        targetUserId
      });
    }

    return mapRow(insertResult.rows[0]);
  }

  /** Only the request's own target_user_id may answer it — a self-check, not a permission key, since this isn't a project-role concern. */
  async answerClarificationRequest(requestId: string, answer: string, actingUserId: string): Promise<ClarificationRequest> {
    const existingResult = await this.pool.query<ClarificationRow>(
      `SELECT ${CLARIFICATION_COLUMNS} FROM leader_clarification_requests WHERE id = $1`,
      [requestId]
    );
    const existing = existingResult.rows[0];
    if (!existing) {
      throw new NotFoundException('Clarification request not found');
    }
    if (existing.target_user_id !== actingUserId) {
      throw new ForbiddenException('Only the person this request was addressed to can answer it');
    }
    if (existing.status !== 'pending') {
      throw new BadRequestException(`This request is already ${existing.status}`);
    }

    const updateResult = await this.pool.query<ClarificationRow>(
      `UPDATE leader_clarification_requests SET status = 'answered', answer = $2, answered_at = now()
       WHERE id = $1 AND status = 'pending' RETURNING ${CLARIFICATION_COLUMNS}`,
      [requestId, answer]
    );
    if (updateResult.rows.length === 0) {
      throw new BadRequestException('This request has already been answered');
    }
    return mapRow(updateResult.rows[0]);
  }
}
