import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../common/authorization/permissions.decorator';
import { PermissionsGuard } from '../common/authorization/permissions.guard';
import { UpdateTaskDto } from './dto/update-task.dto';
import { TaskService } from './task.service';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('tasks')
export class TaskController {
  constructor(private readonly taskService: TaskService) {}

  @RequirePermission('project:read', 'task')
  @Get(':taskId')
  findOne(@Param('taskId') taskId: string) {
    return this.taskService.findOne(taskId);
  }

  @RequirePermission('project:tasks:manage', 'task')
  @Patch(':taskId')
  update(@Param('taskId') taskId: string, @Body() dto: UpdateTaskDto) {
    return this.taskService.update(taskId, dto);
  }

  @RequirePermission('project:tasks:manage', 'task')
  @Delete(':taskId')
  remove(@Param('taskId') taskId: string) {
    return this.taskService.remove(taskId);
  }
}
