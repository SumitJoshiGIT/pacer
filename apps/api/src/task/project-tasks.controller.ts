import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../common/authorization/permissions.decorator';
import { PermissionsGuard } from '../common/authorization/permissions.guard';
import { CreateTaskDto } from './dto/create-task.dto';
import { TaskService } from './task.service';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('projects/:projectId/tasks')
export class ProjectTasksController {
  constructor(private readonly taskService: TaskService) {}

  @RequirePermission('project:read', 'project')
  @Get()
  findAll(@Param('projectId') projectId: string) {
    return this.taskService.findAllForProject(projectId);
  }

  @RequirePermission('project:tasks:manage', 'project')
  @Post()
  create(@Param('projectId') projectId: string, @Body() dto: CreateTaskDto) {
    return this.taskService.createForProject(projectId, dto);
  }
}
