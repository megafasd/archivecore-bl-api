import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import {
  HealthReport,
  IHealthService,
} from '../interfaces/health-service.interface';

@ApiTags('Health')
@Controller({ path: 'health', version: '1' })
export class HealthController {
  constructor(private readonly healthService: IHealthService) {}

  @Get()
  @ApiOperation({
    summary: 'Status of every dependency, the models and the RAG settings',
  })
  check(): Promise<HealthReport> {
    return this.healthService.check();
  }
}
