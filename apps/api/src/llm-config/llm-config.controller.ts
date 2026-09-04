import { Body, Controller, Delete, Get, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { PermissionsGuard } from '../common/authorization/permissions.guard';
import { RequirePermission } from '../common/authorization/permissions.decorator';
import { CreateLlmInstanceDto } from './dto/create-llm-instance.dto';
import { UpdateLlmInstanceDto } from './dto/update-llm-instance.dto';
import { SetInstanceGrantsDto } from './dto/set-instance-grants.dto';
import { LlmConfigService } from './llm-config.service';

@UseGuards(JwtAuthGuard, PermissionsGuard)
@Controller('orgs/:orgId/llm-config')
export class LlmConfigController {
  constructor(private readonly llmConfigService: LlmConfigService) {}

  @RequirePermission('org:ai:read')
  @Get()
  async list(@Param('orgId') orgId: string) {
    return {
      instances: await this.llmConfigService.listForOrg(orgId),
      supportedProviders: this.llmConfigService.listSupportedProviders()
    };
  }

  @RequirePermission('org:ai:manage')
  @Post()
  create(@Param('orgId') orgId: string, @Body() dto: CreateLlmInstanceDto) {
    return this.llmConfigService.create(orgId, dto);
  }

  @RequirePermission('org:ai:manage')
  @Patch(':instanceId')
  update(@Param('orgId') orgId: string, @Param('instanceId') instanceId: string, @Body() dto: UpdateLlmInstanceDto) {
    return this.llmConfigService.update(orgId, instanceId, dto);
  }

  @RequirePermission('org:ai:manage')
  @Delete(':instanceId')
  async remove(@Param('orgId') orgId: string, @Param('instanceId') instanceId: string) {
    await this.llmConfigService.remove(orgId, instanceId);
    return { removed: true };
  }

  @RequirePermission('org:ai:manage')
  @Get(':instanceId/grants')
  listGrants(@Param('orgId') orgId: string, @Param('instanceId') instanceId: string) {
    return this.llmConfigService.listGrants(orgId, instanceId);
  }

  @RequirePermission('org:ai:manage')
  @Put(':instanceId/grants/:projectId')
  async setGrants(
    @Param('orgId') orgId: string,
    @Param('instanceId') instanceId: string,
    @Param('projectId') projectId: string,
    @Body() dto: SetInstanceGrantsDto
  ) {
    await this.llmConfigService.setGrants(orgId, instanceId, projectId, dto.roleIds);
    return { roleIds: dto.roleIds };
  }
}
