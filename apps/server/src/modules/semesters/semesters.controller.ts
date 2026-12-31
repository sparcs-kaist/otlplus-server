import { Controller, Get, Query } from '@nestjs/common'
import { ApiTags } from '@nestjs/swagger'
import { ApiClientVersions } from '@otl/server-nest/common/decorators/api-client-versions.decorator'
import { Public } from '@otl/server-nest/common/decorators/skip-auth.decorator'
import { ISemester } from '@otl/server-nest/common/interfaces'
import { toJsonSemester } from '@otl/server-nest/common/serializer/semester.serializer'

import { SemestersService } from './semesters.service'

@ApiTags('Academic')
@ApiClientVersions('v1')
@Controller('api/semesters')
export class SemestersController {
  constructor(private readonly semestersService: SemestersService) {}

  @Get()
  @Public()
  async getSemesters(@Query() query: ISemester.QueryDto): Promise<ISemester.Response[]> {
    const semesters = await this.semestersService.getSemesters(query)
    return semesters.map((semester) => toJsonSemester(semester))
  }

  @Get('/current')
  @Public()
  async getCurrentSemester(): Promise<ISemester.Response> {
    const semester = await this.semestersService.getCurrentSemester()
    return toJsonSemester(semester)
  }
}
