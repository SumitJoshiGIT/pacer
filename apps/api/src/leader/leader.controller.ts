import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { JwtAuthGuard, requireUserId, type AuthenticatedRequest } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/authorization/permissions.guard';
import { RequirePermission } from '../common/authorization/permissions.decorator';
import { SetLeaderInstanceDto } from './dto/set-leader-instance.dto';
import { CreateClarificationRequestDto } from './dto/create-clarification-request.dto';
import { AnswerClarificationRequestDto } from './dto/answer-clarification-request.dto';
import type { ClarificationStatus } from './interfaces/leader.interface';
import { LeaderService } from './leader.service';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('projects/:projectId/leader')
export class LeaderController {
  constructor(private readonly leaderService: LeaderService) {}

  // org:ai:manage/org:ai:read (source: 'project') — same permission pair
  // project.controller.ts's own PATCH/GET .../llm-default already uses for
  // default_llm_instance_id, since designating a leader is the same kind
  // of "which BYOM instance" AI-configuration action, just a sibling
  // column rather than a new permission concept.
  @RequirePermission('org:ai:manage', 'project')
  @Patch()
  setLeaderInstance(@Param('projectId') projectId: string, @Body() dto: SetLeaderInstanceDto) {
    return this.leaderService.setLeaderInstance(projectId, dto.instanceId);
  }

  @RequirePermission('org:ai:read', 'project')
  @Get()
  getLeaderInstance(@Param('projectId') projectId: string) {
    return this.leaderService.getLeaderInstance(projectId);
  }

  @RequirePermission('org:ai:manage', 'project')
  @Post('clarifications')
  createClarificationRequest(
    @Param('projectId') projectId: string,
    @Body() dto: CreateClarificationRequestDto,
    @Req() req: AuthenticatedRequest
  ) {
    return this.leaderService.createClarificationRequest(projectId, dto, requireUserId(req));
  }

  // project:read, not org:ai:read — this is a communication log a
  // clarification's own target (who may not hold org:ai:read) still needs
  // to be able to see, including requests addressed to them.
  @RequirePermission('project:read', 'project')
  @Get('clarifications')
  listClarificationRequests(@Param('projectId') projectId: string, @Query('status') status?: ClarificationStatus) {
    return this.leaderService.listClarificationRequests(projectId, status);
  }

  @RequirePermission('project:read', 'project')
  @Patch('clarifications/:id/answer')
  answerClarificationRequest(
    @Param('id') id: string,
    @Body() dto: AnswerClarificationRequestDto,
    @Req() req: AuthenticatedRequest
  ) {
    return this.leaderService.answerClarificationRequest(id, dto.answer, requireUserId(req));
  }
}
