import { Injectable } from '@nestjs/common'
import { CourseOrderQuery } from '@otl/server-nest/common/interfaces/v2/ICourseV2'
import { Prisma } from '@prisma/client'

import { formatNewLectureCodeWithDot } from '@otl/prisma-client/common'

import { ECourseV2 } from '../entities/ECourseV2'
import { PrismaService } from '../prisma.service'

/**
 * 베이지안 보정 강도. 평균 점수짜리 가상 후기를 가중치 합 기준 이만큼 더해서 계산함.
 * 후기 가중치는 (√좋아요 + 2) × 0.85^(경과 연수)라, 10 ≈ 좋아요 없는 올해 후기 5개.
 */
export const RATING_PRIOR_WEIGHT = 10

type CurrentSemester = { year: number, semester: number }

/**
 * 점수 높은 순으로 id 정렬. 점수가 없는 id는 맨 뒤.
 * 입력 순서(과목 코드 순)를 유지하는 stable sort라 동점이면 입력 순서를 따름.
 */
export function rankIdsByScore(ids: number[], scoreById: Map<number, number>): number[] {
  return [...ids].sort((a, b) => {
    const sa = scoreById.get(a)
    const sb = scoreById.get(b)
    if (sa === sb) return 0
    if (sa === undefined) return 1
    if (sb === undefined) return -1
    return sb - sa
  })
}

/**
 * grade_sum·load_sum·speech_sum은 각각 Σ(가중치 × 점수 × 3)이므로
 * 세 합을 더한 값 ÷ (9 × 가중치 합) = 세 점수 평균(0~5)의 가중평균.
 */
export function meanScore(scoreSum: number, weight: number): number {
  return weight > 0 ? scoreSum / (9 * weight) : 0
}

/** (C × 전체 평균 + 과목 점수 합) / (C + 과목 가중치 합). 점수 합은 meanScore와 같은 단위(DB의 세 합을 더한 값) */
export function bayesianRating(
  scoreSum: number,
  weight: number,
  globalMean: number,
  priorWeight: number = RATING_PRIOR_WEIGHT,
): number {
  return (priorWeight * globalMean + scoreSum / 9) / (priorWeight + weight)
}

@Injectable()
export class CourseRepositoryV2 {
  constructor(private readonly prisma: PrismaService) {}

  private TYPE_ACRONYMS = {
    GR: 'General Required',
    MGC: 'Mandatory General Courses',
    BE: 'Basic Elective',
    BR: 'Basic Required',
    EG: 'Elective(Graduate)',
    HSE: 'Humanities & Social Elective',
    OE: 'Other Elective',
    ME: 'Major Elective',
    MR: 'Major Required',
  }

  // departmentCode=ETC는 이 목록에 없는 학과 전체를 뜻함. 프론트 학과 필터 칩 목록과 맞춰야 함
  private MAJOR_ACRONYMS = [
    'HSS',
    'CE',
    'BTM',
    'ME',
    'PH',
    'BiS',
    'IE',
    'ID',
    'BS',
    'MAS',
    'NQE',
    'EE',
    'CS',
    'AE',
    'CH',
    'CBE',
    'MS',
    'TS',
    'SS',
    'BCS',
    'AIC',
  ]

  public async getCourses(
    department: number[] | undefined,
    departmentCode: string[] | undefined,
    type: string[] | undefined,
    level: number[] | undefined,
    keyword: string | undefined,
    term: number | undefined,
    order: CourseOrderQuery | undefined,
    offset: number | undefined,
    limit: number | undefined,
    currentSemester?: CurrentSemester, // mostInDemand 정렬에서만 사용
  ): Promise<{ queryResult: ECourseV2.BasicWithProfessors[], totalCount: number }> {
    const DEFAULT_LIMIT = 150
    const departmentFilter = this.departmentFilter(department)
    const departmentCodeFilter = this.departmentCodeFilter(departmentCode)
    const typeFilter = this.typeFilter(type)
    const keywordFilter = this.keywordFilter(keyword)
    const term_filter = this.termFilter(term)
    const levelFilter = this.levelFilter(level)
    const filterList: object[] = [
      departmentFilter,
      departmentCodeFilter,
      typeFilter,
      keywordFilter,
      term_filter,
      levelFilter,
    ].filter((filter): filter is object => filter !== null)

    if (order === 'highestRated') {
      return this.getCoursesRankedBy(filterList, offset ?? 0, limit ?? DEFAULT_LIMIT, (ids) => this.getRatingById(ids))
    }
    if (order === 'mostInDemand') {
      return this.getCoursesRankedBy(filterList, offset ?? 0, limit ?? DEFAULT_LIMIT, (ids) => this.getDemandRateById(ids, currentSemester))
    }

    // [과목 코드 순] (기본) 1) new_code 2) id
    const queryResult = await this.prisma.subject_course.findMany({
      select: ECourseV2.BasicWithProfessorsArgs.select,
      where: {
        AND: filterList,
      },
      orderBy: this.codeOrderBy(),
      skip: offset ?? 0,
      take: limit ?? DEFAULT_LIMIT,
    })

    const queryCountResult = await this.prisma.subject_course.count({
      where: {
        AND: filterList,
      },
    })

    return { queryResult, totalCount: queryCountResult }
  }

  /**
   * 계산된 점수가 높은 순으로 정렬. 점수가 없는 과목(후기 없음, 정원 정보 없음 등)은 맨 뒤.
   * 점수가 같으면 과목 코드 순.
   * Prisma는 계산식으로 orderBy를 못 하므로 id를 메모리에서 정렬한 뒤 요청한 페이지만 조회한다.
   */
  private async getCoursesRankedBy(
    filterList: object[],
    offset: number,
    limit: number,
    getScoreById: (courseIds: number[]) => Promise<Map<number, number>>,
  ): Promise<{ queryResult: ECourseV2.BasicWithProfessors[], totalCount: number }> {
    // 이미 과목 코드 순이므로 아래 stable sort에서 동점 처리 기준이 됨
    const courseIds = (
      await this.prisma.subject_course.findMany({
        select: { id: true },
        where: { AND: filterList },
        orderBy: this.codeOrderBy(),
      })
    ).map((course) => course.id)

    const scoreById = await getScoreById(courseIds)
    const pageIds = rankIdsByScore(courseIds, scoreById).slice(offset, offset + limit)

    const courses = await this.prisma.subject_course.findMany({
      select: ECourseV2.BasicWithProfessorsArgs.select,
      where: { id: { in: pageIds } },
    })
    const courseById = new Map(courses.map((course) => [course.id, course]))
    const queryResult = pageIds
      .map((id) => courseById.get(id))
      .filter((course): course is ECourseV2.BasicWithProfessors => course !== undefined)

    return { queryResult, totalCount: courseIds.length }
  }

  /**
   * [평점 높은 순]
   * 평점 = 후기의 성적·널널·강의 점수 평균(0~5)을 후기 가중치로 가중평균한 값에 베이지안 보정을 적용.
   * 후기가 적은 과목은 전체 평균 쪽으로 당겨져, 후기 몇 개로 상위를 차지하지 못하게 함.
   * 후기가 없는 과목(review_total_weight = 0)은 점수 없음.
   */
  private async getRatingById(courseIds: number[]): Promise<Map<number, number>> {
    const [courses, globalMean] = await Promise.all([
      this.prisma.subject_course.findMany({
        select: {
          id: true,
          grade_sum: true,
          load_sum: true,
          speech_sum: true,
          review_total_weight: true,
        },
        where: { id: { in: courseIds }, review_total_weight: { gt: 0 } },
      }),
      this.getGlobalMeanRating(),
    ])
    return new Map(
      courses.map((c) => [
        c.id,
        bayesianRating(c.grade_sum + c.load_sum + c.speech_sum, c.review_total_weight, globalMean),
      ]),
    )
  }

  /**
   * 베이지안 보정 기준인 전체 평균 평점(0~5). 검색 조건과 무관하게 후기가 있는 전체 과목으로 계산.
   * 과목·강의 정렬이 같은 기준을 쓰도록 공개.
   */
  public async getGlobalMeanRating(): Promise<number> {
    const { _sum: sum } = await this.prisma.subject_course.aggregate({
      where: { review_total_weight: { gt: 0 } },
      _sum: {
        grade_sum: true,
        load_sum: true,
        speech_sum: true,
        review_total_weight: true,
      },
    })
    return meanScore((sum.grade_sum ?? 0) + (sum.load_sum ?? 0) + (sum.speech_sum ?? 0), sum.review_total_weight ?? 0)
  }

  /**
   * [인기 많은 순]
   * 인기도 = 이번 학기 분반들의 (OTL 시간표에 담은 인원 합 / 정원 합).
   * num_people은 실제 수강신청 인원이 아니라 OTL 시간표에 담은 사용자 수 (학사 동기화는 정원만 제공).
   * 정원이 0인(제한 없는) 분반은 제외. 이번 학기에 개설되지 않았거나 정원 정보가 없는 과목은 점수 없음.
   */
  private async getDemandRateById(
    courseIds: number[],
    currentSemester: CurrentSemester | undefined,
  ): Promise<Map<number, number>> {
    if (!currentSemester) return new Map()
    const sums = await this.prisma.subject_lecture.groupBy({
      by: ['course_id'],
      where: {
        course_id: { in: courseIds },
        year: currentSemester.year,
        semester: currentSemester.semester,
        deleted: false,
        limit: { gt: 0 },
      },
      _sum: { num_people: true, limit: true },
    })
    const rateById = new Map<number, number>()
    for (const { course_id, _sum: sum } of sums) {
      const limitSum = sum.limit ?? 0
      if (limitSum > 0) rateById.set(course_id, (sum.num_people ?? 0) / limitSum)
    }
    return rateById
  }

  private codeOrderBy(): Prisma.subject_courseOrderByWithRelationInput[] {
    return [{ new_code: 'asc' }, { id: 'asc' }]
  }

  public departmentFilter(department_ids?: number[]): object | null {
    if (!department_ids) {
      return null
    }
    return {
      department_id: {
        in: department_ids,
      },
    }
  }

  // 같은 코드의 학과(전신 학과 포함)를 모두 조회. ETC는 MAJOR_ACRONYMS에 없는 학과 전체
  public departmentCodeFilter(departmentCodes?: string[]): object | null {
    if (!departmentCodes) {
      return null
    }
    const codes = departmentCodes.filter((code) => code !== 'ETC')
    const conditions: object[] = []
    if (codes.length > 0) {
      conditions.push({ subject_department: { code: { in: codes } } })
    }
    if (departmentCodes.includes('ETC')) {
      conditions.push({ subject_department: { code: { notIn: this.MAJOR_ACRONYMS } } })
    }
    return { OR: conditions }
  }

  public typeFilter(types?: string[]): object | null {
    if (!types) {
      return null
    }

    if (types.includes('ALL')) {
      return null
    }
    if (types.includes('ETC')) {
      const unselected_types = Object.keys(this.TYPE_ACRONYMS)
        .filter((type) => !(type in types))
        .map((type) => this.TYPE_ACRONYMS[type as keyof typeof this.TYPE_ACRONYMS])
      return {
        OR: unselected_types.map((type) => ({
          type_en: {
            contains: type, // OR 조건으로 LIKE와 비슷한 매칭
          },
        })),
      }
    }
    return {
      OR: types.map((type) => ({
        type_en: {
          contains: this.TYPE_ACRONYMS[type as keyof typeof this.TYPE_ACRONYMS],
        },
      })),
    }
  }

  public termFilter(term?: number): object | null {
    // 설정 없는 경우 all
    if (!term && term !== 0) {
      return null
    }
    const current_year = new Date().getFullYear()

    const termFilter: Prisma.subject_courseWhereInput = {
      lecture: {
        some: {
          year: {
            gte: current_year - term,
          },
        },
      },
    }
    return termFilter
  }

  public keywordFilter(keyword?: string, isCourse = true): object | null {
    if (!keyword) {
      return null
    }

    const keyword_trimed = keyword.trim()
    const keyword_space_removed = keyword_trimed.replace(/\s/g, '')
    const title_filter = {
      title_no_space: {
        contains: keyword_space_removed,
      },
    }
    const en_title_filter = {
      title_en_no_space: {
        contains: keyword_space_removed,
      },
    }
    const department_name_filter = {
      subject_department: {
        name: keyword_trimed,
      },
    }
    const department_name_en_filter = {
      subject_department: {
        name_en: keyword_trimed,
      },
    }
    const professors_professor_name_filter = isCourse
      ? {
        subject_course_professors: {
          some: {
            professor: {
              professor_name: {
                contains: keyword_trimed,
              },
            },
          },
        },
      }
      : {
        subject_lecture_professors: {
          some: {
            professor: {
              professor_name: {
                contains: keyword_trimed,
              },
            },
          },
        },
      }
    const professors_professor_name_en_filter = isCourse
      ? {
        subject_course_professors: {
          some: {
            professor: {
              professor_name_en: {
                contains: keyword_trimed,
              },
            },
          },
        },
      }
      : {
        subject_lecture_professors: {
          some: {
            professor: {
              professor_name_en: {
                contains: keyword_trimed,
              },
            },
          },
        },
      }

    const old_code_filter = {
      old_code: {
        contains: keyword_space_removed,
      },
    }

    const new_code_filter = {
      new_code: {
        contains: formatNewLectureCodeWithDot(keyword_space_removed),
      },
    }
    return {
      OR: [
        title_filter,
        en_title_filter,
        old_code_filter,
        new_code_filter,
        department_name_filter,
        department_name_en_filter,
        professors_professor_name_filter,
        professors_professor_name_en_filter,
      ],
    }
  }

  public levelFilter(levels?: number[]): object | null {
    if (!levels) {
      return null
    }

    const levelDigits = levels.map((l) => l.toString()[0])

    // ETC일 경우: level이 선택된 levelDigit들에 **포함되지 않는** 값
    // if (levels.includes('ETC')) {
    //   return {
    //     level: {
    //       notIn: levelDigits,
    //     },
    //   }
    // }

    // 일반적인 in 조건
    return {
      level: {
        in: levelDigits,
      },
    }
  }

  // course 상세정보 가져오기 (id)
  public async getCourseById(courseId: number): Promise<{
    course: ECourseV2.CourseDetail | null
    lectures: ECourseV2.CourseNestedLectures[]
  }> {
    const course = await this.prisma.subject_course.findUnique({
      where: { id: courseId },
      select: ECourseV2.CourseDetailArgs.select,
    })

    const lectures = await this.prisma.subject_lecture.findMany({
      where: { course_id: courseId },
      select: ECourseV2.courseNestedLecturesArgs.select,
      orderBy: [{ year: 'desc' }, { semester: 'desc' }, { class_no: 'asc' }],
    })
    return { course, lectures }
  }

  // 주어진 course들 중 해당 학기에 개설된(삭제되지 않은 lecture가 있는) course의 id들
  public async getOpenCourseIds(courseIds: number[], year: number, semester: number): Promise<number[]> {
    if (courseIds.length === 0) {
      return []
    }
    const openLectures = await this.prisma.subject_lecture.findMany({
      where: {
        course_id: { in: courseIds },
        year,
        semester,
        deleted: false,
      },
      select: { course_id: true },
      distinct: ['course_id'],
    })
    return openLectures.map((lecture) => lecture.course_id)
  }

  // @Todo : 성능 최적화를 하려 한다면 User가 들은 coruse, lecture 찾는 메서드 캐싱
  // 수강 여부 확인을 위해 수강한 course의 id list를 반환하는 메서드
  public async getTakenCourseIdsByUser(userId: number): Promise<number[]> {
    // user가 수강한 lecture의 id들
    const takenLectures = await this.prisma.session_userprofile_taken_lectures.findMany({
      where: { userprofile_id: userId },
      select: { lecture_id: true },
    })
    const lectureIds = takenLectures.map((lt) => lt.lecture_id)
    if (lectureIds.length === 0) {
      return []
    }

    // lecture id들로 부터 course id 찾기
    const takenCourses = await this.prisma.subject_lecture.findMany({
      where: { id: { in: lectureIds } },
      select: { course_id: true },
      distinct: ['course_id'],
    })
    return takenCourses.map((tc) => tc.course_id)
  }

  // 특정 course에 대해서 user가 수강한 lecture 가져오기 (id만)
  // @Todo : LectureV2Repository로 옮기기
  public async getTakenLectureIdsByUser(userId: number, courseId: number): Promise<number[]> {
    // 1) 본인이 수강한 lecture 가져오기 : (lecture id, course_id)가져오기
    const takenLectureIds = await this.prisma.session_userprofile_taken_lectures.findMany({
      where: { userprofile_id: userId },
      select: {
        lecture_id: true,
      },
    })
    // 2)  해당 course에 속한 lecture인지 필터링
    const lecturesInCourse = await this.prisma.subject_lecture.findMany({
      where: { course_id: courseId },
      select: { id: true },
    })
    const lectureIdsInCourse = lecturesInCourse.map((lec) => lec.id)
    return takenLectureIds.map((lt) => lt.lecture_id).filter((id) => lectureIdsInCourse.includes(id))
  }
}
