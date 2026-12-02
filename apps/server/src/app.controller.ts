import { Controller, Get } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'

import { AppService } from './app.service'
import { ApiClientVersions } from './common/decorators/api-client-versions.decorator'
import { Public } from './common/decorators/skip-auth.decorator'

@ApiTags('Operations')
@ApiClientVersions('internal')
@Controller()
export class AppController {
  constructor(private readonly appService: AppService) {}

  @Get('/')
  @Public()
  getHello(): string {
    return this.appService.getHello()
  }
}
