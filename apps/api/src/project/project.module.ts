import { Module } from '@nestjs/common';
import { LlmConfigModule } from '../llm-config/llm-config.module';
import { ProjectController } from './project.controller';
import { ProjectService } from './project.service';

@Module({
  imports: [LlmConfigModule],
  controllers: [ProjectController],
  providers: [ProjectService],
  exports: [ProjectService],
})
export class ProjectModule {}
