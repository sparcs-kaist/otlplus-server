import { Controller, Get } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { ApiClientVersions } from '@otl/server-nest/common/decorators/api-client-versions.decorator'
import { Public } from '@otl/server-nest/common/decorators/skip-auth.decorator'
import { INotice } from '@otl/server-nest/common/interfaces'
import { toJsonNoticeBasic } from '@otl/server-nest/common/serializer/notices.serializer'

import { NoticesService } from './notices.service'

@ApiTags('Notifications')
@ApiClientVersions('v1')
@Controller('api/notices')
export class NoticesController {
  constructor(private readonly noticesService: NoticesService) {}

  @Public()
  @Get()
  async getNotices(): Promise<INotice.Basic[]> {
    const notices = await this.noticesService.getNotices()

    return notices.map(toJsonNoticeBasic)
  }
}
