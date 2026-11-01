import { BadRequestException, Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../common/authorization/permissions.decorator';
import { PermissionsGuard } from '../common/authorization/permissions.guard';
import { GraphService, IMPACT_WINDOWS, type ImpactWindow } from './graph.service';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@RequirePermission('project:read', 'project')
@Controller('projects/:projectId/graph')
export class GraphController {
  constructor(private readonly graphService: GraphService) {}

  // Nullable, not a 404 — "no commit_trees rows yet" (repo connected but no
  // push processed) is a normal, common state, same reasoning as
  // GithubIntegrationController's getRepository.
  @Get('tree')
  getTree(@Param('projectId') projectId: string) {
    return this.graphService.getFileTree(projectId);
  }

  @Get('files/history')
  getFileHistory(@Param('projectId') projectId: string, @Query('path') path: string) {
    if (!path) {
      throw new BadRequestException('Missing path query parameter');
    }
    return this.graphService.getFileHistory(projectId, path);
  }

  // Nullable, not a 404 — same reasoning as getTree above.
  @Get('ownership')
  getOwnership(@Param('projectId') projectId: string) {
    return this.graphService.getOwnership(projectId);
  }

  @Get('impact')
  getImpact(@Param('projectId') projectId: string, @Query('window') window?: string) {
    if (window !== undefined && !IMPACT_WINDOWS.includes(window as ImpactWindow)) {
      throw new BadRequestException(`window must be one of ${IMPACT_WINDOWS.join(', ')}`);
    }
    return this.graphService.getImpact(projectId, (window as ImpactWindow | undefined) ?? 'all');
  }

  // Nullable, not a 404 — same reasoning as getTree above.
  @Get('debt-heatmap')
  getDebtHeatmap(@Param('projectId') projectId: string) {
    return this.graphService.getDebtHeatmap(projectId);
  }

  @Get('blast-radius')
  getBlastRadius(@Param('projectId') projectId: string, @Query('path') path: string) {
    if (!path) {
      throw new BadRequestException('Missing path query parameter');
    }
    return this.graphService.getBlastRadius(projectId, path);
  }

  @Get('discussions')
  getDiscussions(@Param('projectId') projectId: string, @Query('path') path: string) {
    if (!path) {
      throw new BadRequestException('Missing path query parameter');
    }
    return this.graphService.getDiscussions(projectId, path);
  }

  // Nullable, not a 404 — same reasoning as getTree above.
  @Get('canvas')
  getGraph(@Param('projectId') projectId: string) {
    return this.graphService.getGraph(projectId);
  }
}
