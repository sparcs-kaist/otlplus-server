import { Injectable } from '@nestjs/common'
import { CourseOrderQuery } from '@otl/server-nest/common/interfaces/v2/ICourseV2'
import { Prisma } from '@prisma/client'

import { PrismaService } from '@otl/prisma-client/prisma.service'

import { ELecture } from '../entities/ELecture'
import { ELectureV2 } from '../entities/ELectureV2'
import { EProfessorV2 } from '../entities/EProfessorV2'
import { bayesianRating, CourseRepositoryV2, rankIdsByScore } from './course.v2.repository'

@Injectable()
export class LectureRepositoryV2 {
  constructor(
    private readonly prisma: PrismaService,
    private readonly courseRepository: CourseRepositoryV2,
  ) {}

  async filterByRequest(
    keyword: string | undefined,
    type: string[] | undefined,
    department: number[] | undefined,
    departmentCode: string[] | undefined,
    level: number[] | undefined,
    year: number, // year required
    semester: number, // semester required
    day: number | undefined,
    begin: number | undefined,
    end: number | undefined,
    order: CourseOrderQuery | undefined,
    limit: number | undefined,
    offset: number | undefined,
  ): Promise<ELectureV2.Basic[]> {
    const DEFAULT_LIMIT = 300
    const researchTypes = ['Individual Study', 'Thesis Study(Undergraduate)', 'Thesis Research(MA/phD)']

    const semesterFilter = this.semesterFilter(year, semester)
    const timeFilter = this.timeFilter(day, begin, end)
    const departmentFilter = this.courseRepository.departmentFilter(department)
    const departmentCodeFilter = this.courseRepository.departmentCodeFilter(departmentCode)
    const typeFilter = this.courseRepository.typeFilter(type)
    const keywordFilter = this.courseRepository.keywordFilter(keyword, false)
    const levelFilter = this.courseRepository.levelFilter(level)
    const researchFilter = researchTypes.map((researchType) => ({
      type_en: {
        not: researchType,
      },
    }))
    const defaultFilter = {
      AND: [
        {
          deleted: false,
        },
        ...researchFilter,
      ],
    }

    const filters: object[] = [
      semesterFilter,
      timeFilter,
      departmentFilter,
      departmentCodeFilter,
      typeFilter,
      keywordFilter,
      defaultFilter,
      levelFilter,
    ].filter((filter): filter is object => filter !== null)

    if (order === 'highestRated' || order === 'mostInDemand') {
      return this.getLecturesRankedBy(filters, order, offset ?? 0, limit ?? DEFAULT_LIMIT)
    }

    // [과목 코드 순] (기본)
    const queryResult = await this.prisma.subject_lecture.findMany({
      where: {
        AND: filters,
      },
      select: ELectureV2.BasicArgs.select,
      orderBy: this.codeOrderBy(),
      skip: offset ?? 0,
      take: limit ?? DEFAULT_LIMIT,
    })

    return queryResult
  }

  /**
   * 과목사전(CourseRepositoryV2)과 같은 기준으로 분반 단위 정렬. 점수가 없으면 맨 뒤, 동점이면 과목 코드 순.
   * - highestRated: 분반의 후기 점수(같은 과목·교수 후기 기준)에 과목과 같은 전체 평균으로 베이지안 보정
   * - mostInDemand: 분반의 (OTL 시간표에 담은 인원 / 정원). 검색이 학기 단위라 해당 학기 분반 기준. 정원 0이면 점수 없음
   * Prisma는 계산식으로 orderBy를 못 하므로 id를 메모리에서 정렬한 뒤 요청한 페이지만 조회한다.
   */
  private async getLecturesRankedBy(
    filters: object[],
    order: 'highestRated' | 'mostInDemand',
    offset: number,
    limit: number,
  ): Promise<ELectureV2.Basic[]> {
    // 이미 과목 코드 순이므로 rankIdsByScore의 stable sort에서 동점 처리 기준이 됨
    const [lectures, globalMean] = await Promise.all([
      this.prisma.subject_lecture.findMany({
        where: { AND: filters },
        select: {
          id: true,
          grade_sum: true,
          load_sum: true,
          speech_sum: true,
          review_total_weight: true,
          num_people: true,
          limit: true,
        },
        orderBy: this.codeOrderBy(),
      }),
      order === 'highestRated' ? this.courseRepository.getGlobalMeanRating() : Promise.resolve(0),
    ])

    const scoreById = new Map<number, number>()
    for (const l of lectures) {
      if (order === 'highestRated' && l.review_total_weight > 0) {
        scoreById.set(l.id, bayesianRating(l.grade_sum + l.load_sum + l.speech_sum, l.review_total_weight, globalMean))
      }
      if (order === 'mostInDemand' && l.limit > 0) {
        scoreById.set(l.id, (l.num_people ?? 0) / l.limit)
      }
    }

    const pageIds = rankIdsByScore(
      lectures.map((l) => l.id),
      scoreById,
    ).slice(offset, offset + limit)
    const page = await this.prisma.subject_lecture.findMany({
      where: { id: { in: pageIds } },
      select: ELectureV2.BasicArgs.select,
    })
    const lectureById = new Map(page.map((l) => [l.id, l]))
    return pageIds.map((id) => lectureById.get(id)).filter((l): l is ELectureV2.Basic => l !== undefined)
  }

  /**
   * [과목 코드 순]
   * 1) year 2) semester 3) old_code 4) class_no 5) id
   * 과목 사전은 new_code를, 시간표는 old_code를 기준으로 씀.
   */
  private codeOrderBy(): Prisma.subject_lectureOrderByWithRelationInput[] {
    return [{ year: 'desc' }, { semester: 'desc' }, { old_code: 'asc' }, { class_no: 'asc' }, { id: 'asc' }]
  }

  getResearchLectureQuery(): Prisma.subject_lectureWhereInput {
    return {
      type_en: {
        in: ['Individual Study', 'Thesis Study(Undergraduate)', 'Thesis Research(MA/phD)'],
      },
    }
  }

  public semesterFilter(year?: number, semester?: number): object | null {
    if (!year && !semester) {
      return null
    }
    if (!year) {
      return {
        semester: {
          in: semester,
        },
      }
    }
    if (!semester) {
      return {
        years: {
          equals: semester,
        },
      }
    }
    return {
      AND: [
        {
          year: {
            equals: year,
          },
        },
        {
          semester: {
            equals: semester,
          },
        },
      ],
    }
  }

  public timeFilter(day?: number, begin?: number, end?: number): object | null {
    const datetimeBegin = begin !== undefined && begin !== null ? this.datetimeConverter(begin) : undefined
    const datetimeEnd = end !== undefined && end !== null && end < 1440 ? this.datetimeConverter(end) : undefined

    const result: any = {}

    if (day !== undefined && day !== null) {
      result.day = day
    }
    if (datetimeBegin) {
      result.begin = { gte: datetimeBegin }
    }
    if (datetimeEnd) {
      result.end = { lte: datetimeEnd }
    }

    return Object.keys(result).length > 0 ? { subject_classtime: { some: result } } : null
  }

  public datetimeConverter(time: number): Date {
    const hour = Math.floor(time / 60)
    const minute = time % 60

    // 1970-01-01 날짜로 고정된 Date 객체 생성
    const date = new Date('1970-01-01T00:00:00.000Z')
    date.setUTCHours(hour, minute, 0, 0) // UTC 시간을 설정

    return date
  }

  // 한 강의에 연관된 professors, classtimes, examtimes 가져오기
  // [id, classTimes, examTimes, professors] 세트를 return
  public async getLectureMetadataByIds(
    ids: number[],
  ): Promise<Array<[number, ELectureV2.ClassTime[], ELectureV2.ExamTime[], EProfessorV2.Basic[]]>> {
    if (!ids || ids.length === 0) return []

    const [classTimes, examTimes, professorLinks] = await Promise.all([
      this.prisma.subject_classtime.findMany({
        where: { lecture_id: { in: ids } },
        select: { lecture_id: true, ...ELectureV2.ClassTimeArgs.select },
      }),
      this.prisma.subject_examtime.findMany({
        where: { lecture_id: { in: ids } },
        select: { lecture_id: true, ...ELectureV2.ExamTimeArgs.select },
      }),
      this.prisma.subject_lecture_professors.findMany({
        where: { lecture_id: { in: ids } },
        select: {
          lecture_id: true,
          professor: { select: EProfessorV2.BasicArgs.select },
        },
      }),
    ])

    // 1) classTimes: lecture_id -> ClassTime[]
    const ctByLecture = new Map<number, ELectureV2.ClassTime[]>()
    for (const ct of classTimes as Array<ELectureV2.ClassTime & { lecture_id: number }>) {
      const arr = ctByLecture.get(ct.lecture_id) ?? []
      arr.push(ct)
      ctByLecture.set(ct.lecture_id, arr)
    }

    // 2) examTimes: lecture_id -> ExamTime[]
    const etByLecture = new Map<number, ELectureV2.ExamTime[]>()
    for (const et of examTimes as Array<ELectureV2.ExamTime & { lecture_id: number }>) {
      // const key = (et as any).lecture_id as number
      // if (!etByLecture.has(key)) {
      //   etByLecture.set(key, et)
      // }
      const arr = etByLecture.get(et.lecture_id) ?? []
      arr.push(et)
      etByLecture.set(et.lecture_id, arr)
    }

    // 3) professors: lecture_id -> ProfessorBasic[]
    const profByLecture = new Map<number, EProfessorV2.Basic[]>()
    for (const link of professorLinks as Array<{ lecture_id: number, professor: EProfessorV2.Basic }>) {
      const arr = profByLecture.get(link.lecture_id) ?? []
      arr.push(link.professor)
      profByLecture.set(link.lecture_id, arr)
    }

    return ids.map((id) => [id, ctByLecture.get(id) ?? [], etByLecture.get(id) ?? [], profByLecture.get(id) ?? []])
  }

  // year, semester 필터링 버전 + userId 만으로 조회
  async getTakenLecturesBySemester(userId: number, year: number, semester: number): Promise<ELecture.Details[]> {
    const lectures = (
      await this.prisma.session_userprofile_taken_lectures.findMany({
        where: {
          userprofile_id: userId,
          lecture: {
            year,
            semester,
          },
        },
        include: {
          lecture: {
            include: ELecture.Details.include,
          },
        },
      })
    ).map((takenLecture) => takenLecture.lecture)
    return lectures
  }
}
