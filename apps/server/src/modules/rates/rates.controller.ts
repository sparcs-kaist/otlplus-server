import { Body, Controller, Post } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { ApiClientVersions } from '@otl/server-nest/common/decorators/api-client-versions.decorator'
import { GetUser } from '@otl/server-nest/common/decorators/get-user.decorator'
import { IRate } from '@otl/server-nest/common/interfaces'
import { toJsonRate } from '@otl/server-nest/common/serializer/rate.serializer'
import { session_userprofile } from '@prisma/client'

import { RatesService } from './rates.service'

@ApiTags('Reviews')
@ApiClientVersions('v1')
@Controller('api/rates')
export class RatesController {
  constructor(private readonly ratesService: RatesService) {}

  @Post()
  async createRates(@Body() body: IRate.CreateDto, @GetUser() user: session_userprofile): Promise<IRate.Basic> {
    const rate = await this.ratesService.createRate(body, user)
    return toJsonRate(rate)
  }
}
