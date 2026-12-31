import { Controller, Get } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { ApiClientVersions } from '@otl/server-nest/common/decorators/api-client-versions.decorator'
import { Public } from '@otl/server-nest/common/decorators/skip-auth.decorator'

@ApiTags('Operations')
@ApiClientVersions('internal')
@Controller('api/status')
export class StatusController {
  @Get()
  @Public()
  getStatus(): string {
    return 'I am Healthy!'
  }
}
