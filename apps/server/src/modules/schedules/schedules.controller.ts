import { Controller, Get } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { ApiClientVersions } from '@otl/server-nest/common/decorators/api-client-versions.decorator'
import { Public } from '@otl/server-nest/common/decorators/skip-auth.decorator'
import { ISchedules } from '@otl/server-nest/common/interfaces'
import { toJsonSchedules } from '@otl/server-nest/common/serializer/schedule.serializer'

import { SchedulesService } from './schedules.service'

@ApiTags('Academic')
@ApiClientVersions('v2')
@Controller('api/v2/schedules')
export class SchedulesController {
  constructor(private readonly schedulesService: SchedulesService) {}

  @Get()
  @Public()
  async getSchedules(): Promise<ISchedules.SchedulesResponse> {
    const { schedules } = await this.schedulesService.getSchedules()
    schedules.map((schedule) => toJsonSchedules(schedule))
    return { schedules }
  }
}
