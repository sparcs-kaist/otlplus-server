import { ApiPropertyOptional } from '@nestjs/swagger'
import { Transform } from 'class-transformer'
import {
  IsArray, IsIn, IsInt, IsNumber, IsOptional, IsString,
} from 'class-validator'

import { IDepartmentV2 } from './IDepartmentV2'
import { IProfessorV2 } from './IProfessorV2'

// 과목 목록 정렬: code = 과목 코드 순(기본), highestRated = 평점 높은 순, mostInDemand = 관심 많은 순(이번 학기 OTL 시간표에 담은 인원 / 정원)
export const COURSE_ORDERS = ['code', 'highestRated', 'mostInDemand'] as const
export type CourseOrderQuery = (typeof COURSE_ORDERS)[number]
// 강의(시간표) 목록 정렬. 과목 정렬과 별개
export type LectureOrderQuery = 'code' | 'popular' | 'studentCount'
export type level = 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900
export type CourseType = 'ALL' | 'BR' | 'BE' | 'MR' | 'ME' | 'MGC' | 'HSE' | 'GR' | 'EG' | 'OE' | 'ETC'

export namespace ICourseV2 {
  export interface Basic {
    id: number
    name: string // ko : title / en : title_en
    code: string // new_code
    type: string // ko, en 구분
    department: IDepartmentV2.Basic
    professors: IProfessorV2.Basic[]
    summary: string
    open: boolean // 현재학기 개설 여부
    completed: boolean // 수강 여부 (authorized 안되어 있으면 false)
  }

  export interface Detail {
    id: number
    name: string
    code: string
    type: string
    department: IDepartmentV2.Basic
    // 개설 이력
    history: {
      year: number
      semester: number
      classes: {
        lectureId: number
        subtitle: string // 부제
        classNo: string // 분반
        professors: IProfessorV2.Basic[] // 해당 분반의 교수님
      }[]
      myLectureId: number | null // 내가 수강한 분반의 lectureId
    }[]
    summary: string
    classDuration: number // 강의시간
    expDuration: number // 실험시간
    credit: number
    creditAU: number
  }

  export class Query {
    @IsOptional()
    @Transform(({ value }) => (typeof value === 'string' ? [value] : value))
    @IsArray()
    @IsIn(['ALL', 'BR', 'BE', 'MR', 'ME', 'MGC', 'HSE', 'GR', 'EG', 'OE', 'ETC'], {
      each: true,
      message: 'type[] must be valid CourseType',
    })
    type?: CourseType[]

    @IsOptional()
    @Transform(({ value }) => {
      if (Array.isArray(value)) return value.map(Number)
      if (typeof value === 'string') {
        try {
          // JSON 문자열 형태일 때
          if (value.startsWith('[') && value.endsWith(']')) {
            return JSON.parse(value).map(Number)
          }
          // 콤마 구분일 때
          return value.split(',').map(Number)
        }
        catch {
          return [Number(value)]
        }
      }
      return value
    })
    @IsArray()
    @IsInt({ each: true })
    @ApiPropertyOptional({
      type: [Number],
      description: 'Department IDs (exact match). departmentCode와 함께 쓸 수 없음',
    })
    department?: number[] // 각 department의 id

    @IsOptional()
    @Transform(({ value }) => (typeof value === 'string' ? [value] : value))
    @IsArray()
    @IsString({ each: true })
    @ApiPropertyOptional({
      type: [String],
      description: 'Department codes (e.g. CS). 같은 코드의 학과를 모두 조회, ETC는 주요 학과 외 전체',
    })
    departmentCode?: string[] // 학과 코드

    @IsOptional()
    @Transform(({ value }) => {
      if (Array.isArray(value)) return value.map(Number)
      if (typeof value === 'string') {
        try {
          // JSON 문자열 형태일 때
          if (value.startsWith('[') && value.endsWith(']')) {
            return JSON.parse(value).map(Number)
          }
          // 콤마 구분일 때
          return value.split(',').map(Number)
        }
        catch {
          return [Number(value)]
        }
      }
      return value
    })
    @IsArray()
    @IsInt({ each: true })
    @IsIn([100, 200, 300, 400, 500, 600, 700, 800, 900], {
      each: true,
      message: 'level[] must be one of 100..900',
    })
    level?: level[]

    @IsOptional()
    @Transform(({ value }) => Number(value))
    @IsInt()
    term?: number // 과목 기간 (최근 n년 이내 검색)

    @IsOptional()
    @IsString()
    keyword?: string // 검색어

    @IsOptional()
    @IsString()
    @IsIn(COURSE_ORDERS, { message: `order must be one of ${COURSE_ORDERS.map((o) => `'${o}'`).join(', ')}` })
    @ApiPropertyOptional({
      enum: COURSE_ORDERS,
      default: 'code',
      description:
        'code: 과목 코드 순(기본), highestRated: 평점 높은 순, mostInDemand: 관심 많은 순(이번 학기 OTL 시간표에 담은 인원 / 정원, 이번 학기 미개설 과목은 맨 뒤)',
    })
    order?: CourseOrderQuery

    @IsOptional()
    @IsNumber()
    @Transform(({ value }) => parseInt(value))
    offset?: number

    @IsOptional()
    @IsNumber()
    @Transform(({ value }) => parseInt(value))
    limit?: number
  }
  export interface WritableReview {
    lectureId: number
    name: string
    totalRemainingCount: number
  }

  export interface GETCoursesResponse {
    courses: Basic[]
    totalCount: number
  }
}
