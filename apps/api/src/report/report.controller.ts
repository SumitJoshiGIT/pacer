import { Body, Controller, Get, Post, Query, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { RequirePermission } from '../common/authorization/permissions.decorator';
import { PermissionsGuard } from '../common/authorization/permissions.guard';
import { CreateReportDto } from './dto/create-report.dto';
import { ReportService } from './report.service';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('reports')
export class ReportController {
  constructor(private readonly reportService: ReportService) {}

  @RequirePermission('org:read', 'query')
  @Get()
  findAll(@Query('orgId') orgId: string) {
    return this.reportService.findAll(orgId);
  }

  @RequirePermission('org:reports:manage', 'body')
  @Post()
  create(@Body() dto: CreateReportDto) {
    return this.reportService.create(dto);
  }
}
