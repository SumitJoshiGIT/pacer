import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../common/authorization/permissions.decorator';
import { PermissionsGuard } from '../common/authorization/permissions.guard';
import { AddRepositoryDto } from './dto/add-repository.dto';
import { GithubService } from './github.service';

// Permissions sit on each handler because PermissionsGuard reads handler
// metadata only. Reading a repo's state takes project:read; anything that
// exposes the org's repo list or changes the connection takes project:manage.
@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('projects/:projectId')
export class GithubIntegrationController {
  constructor(private readonly githubService: GithubService) {}

  @RequirePermission('project:manage', 'project')
  @Get('github/install-url')
  getInstallUrl(@Param('projectId') projectId: string) {
    return { url: this.githubService.buildInstallUrl(projectId) };
  }

  @RequirePermission('project:manage', 'project')
  @Get('github/candidates')
  getCandidates(@Param('projectId') projectId: string) {
    return this.githubService.getCandidates(projectId);
  }

  @RequirePermission('project:read', 'project')
  @Get('github/events')
  getEvents(@Param('projectId') projectId: string, @Query('limit') limit?: string) {
    const parsed = limit ? Number(limit) : 20;
    return this.githubService.getRecentEvents(projectId, Number.isFinite(parsed) ? parsed : 20);
  }

  // Nullable, not a 404 — "no repository connected yet" is a normal, common
  // state for a project, not an error condition a caller needs to catch.
  @RequirePermission('project:read', 'project')
  @Get('repository')
  getRepository(@Param('projectId') projectId: string) {
    return this.githubService.getRepository(projectId);
  }

  // Starts indexing a whole repository into this project.
  @RequirePermission('project:manage', 'project')
  @Post('repository')
  addRepository(@Param('projectId') projectId: string, @Body() dto: AddRepositoryDto) {
    return this.githubService.addRepository(projectId, dto);
  }

  // Costs GitHub API quota.
  @RequirePermission('project:manage', 'project')
  @Post('repository/sync')
  @HttpCode(202)
  async requestSync(@Param('projectId') projectId: string) {
    await this.githubService.requestSync(projectId);
    return { queued: true };
  }

  @RequirePermission('project:manage', 'project')
  @Delete('repository')
  removeRepository(@Param('projectId') projectId: string) {
    return this.githubService.removeRepository(projectId);
  }
}
