import { Controller, Get } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { ApiClientVersions } from '@otl/server-nest/common/decorators/api-client-versions.decorator'
import { Public } from '@otl/server-nest/common/decorators/skip-auth.decorator'
import { IPlanner } from '@otl/server-nest/common/interfaces'

import { TracksService } from './tracks.service'

@ApiTags('Academic')
@ApiClientVersions('v1')
@Controller('/api/tracks')
export class TracksController {
  constructor(private readonly tracksService: TracksService) {}

  @Get()
  @Public()
  async getTracks(): Promise<{
    general: IPlanner.ITrack.General[]
    major: IPlanner.ITrack.Major[]
    additional: IPlanner.ITrack.Additional[]
  }> {
    return await this.tracksService.getAllTrack()
  }
}
