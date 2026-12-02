import { BadRequestException, Injectable } from '@nestjs/common'
import { ICourseV2, IProfessorV2 } from '@otl/server-nest/common/interfaces/v2'
import { SemestersServiceV2 } from '@otl/server-nest/modules/semesters/v2/semesters.service'
import { session_userprofile, subject_semester } from '@prisma/client'

import { ECourseV2 } from '@otl/prisma-client/entities'
import { CourseRepositoryV2, LectureRepository } from '@otl/prisma-client/repositories'
import { ProfessorRepositoryV2 } from '@otl/prisma-client/repositories/professor.repository.v2'

type language = 'ko' | 'en'

type courseHistory = {
  year: number
  semester: number
  // 그 학기에 개설된 분반들
  classes: {
    lectureId: number
    subtitle: string
    classNo: string
    // 각 분반의 담당 교수님(들)
    professors: IProfessorV2.Basic[]
  }[]
  myLectureId: number | null
}

const fallbackEmpty = (preferred?: string | null, fallback?: string | null) => (preferred ?? '').trim() || (fallback ?? '')

function toICourseBasic(
  c: ECourseV2.BasicWithProfessors,
  lang: language,
  open: boolean,
  completed: boolean,
): ICourseV2.Basic {
  return {
    id: c.id,
    name: lang === 'en' ? fallbackEmpty(c.title_en, c.title) : c.title,
    code: c.new_code,
    type: lang === 'en' ? fallbackEmpty(c.type_en, c.type) : c.type,
    department: {
      id: c.subject_department.id,
      name:
        lang === 'en'
          ? fallbackEmpty(c.subject_department.name_en, c.subject_department.name)
          : c.subject_department.name,
    },
    professors: c.subject_course_professors.map((p) => ({
      id: p.professor.id,
      name:
        lang === 'en'
          ? fallbackEmpty(p.professor.professor_name_en, p.professor.professor_name)
          : p.professor.professor_name,
    })),
    summary: c.summury, // @Todo : summary db 필드 오타 수정
    open,
    completed,
  }
}

@Injectable()
export class CoursesServiceV2 {
  constructor(
    private readonly courseRepository: CourseRepositoryV2,
    private readonly lectureRepository: LectureRepository,
    private readonly professorRepository: ProfessorRepositoryV2,
    private readonly semestersService: SemestersServiceV2,
  ) {}

  public async getCourses(
    query: ICourseV2.Query,
    user: session_userprofile | null,
    lang: language,
  ): Promise<ICourseV2.GETCoursesResponse> {
    const {
      department, departmentCode, type, level, keyword, term, order, offset, limit,
    } = query
    if (department && departmentCode) {
      throw new BadRequestException('department and departmentCode cannot be used together')
    }
    // 학기 정보가 없으면 모든 course를 미개설로 취급
    const currentSemester: subject_semester | undefined = await this.semestersService.getCurrentSemester()
    const { queryResult, totalCount } = await this.courseRepository.getCourses(
      department,
      departmentCode,
      type,
      level,
      keyword,
      term,
      order,
      offset,
      limit,
      currentSemester ? { year: currentSemester.year, semester: currentSemester.semester } : undefined,
    )

    const [openCourseIds, userTakenCourseIds] = await Promise.all([
      currentSemester
        ? this.courseRepository.getOpenCourseIds(
          queryResult.map((course) => course.id),
          currentSemester.year,
          currentSemester.semester,
        )
        : Promise.resolve<number[]>([]),
      user ? this.courseRepository.getTakenCourseIdsByUser(user.id) : Promise.resolve<number[]>([]),
    ])

    const localizedResult = queryResult.map((course) => toICourseBasic(course, lang, openCourseIds.includes(course.id), userTakenCourseIds.includes(course.id)))
    return {
      courses: localizedResult,
      totalCount,
    }
  }

  // detailed version
  public async getCourseById(
    courseId: number,
    user: session_userprofile | null,
    user_language: language,
  ): Promise<ICourseV2.Detail> {
    const { course, lectures } = await this.courseRepository.getCourseById(courseId)
    // 에러 처리 : course 조회에 실패한 경우
    if (!course) {
      throw new Error('Invalid course id')
    }
    // lecture 정보 없는 course는 없다고 가정 (쿼리 확인 결과 3개가 있으나 무시)
    if (lectures.length === 0) {
      throw new Error('Invalid course id')
    }

    const userTakenLectureIds = (!user ? [] : await this.lectureRepository.getTakenLectures(user)).map((lec) => lec.id)
    const Histories: courseHistory[] = []

    // year와 semester 단위로 묶기
    for (const lec of lectures) {
      if (lec.year && lec.semester) {
        // professor 테이블에서 이름 찾아서 가져오기
        const professor_obj = await Promise.all(
          lec.subject_lecture_professors.map(async (p) => {
            const professor = await this.professorRepository.getProfessorById(p.professor_id)
            if (!professor) {
              throw new Error('Unexpected Error')
            }
            return {
              id: professor?.id,
              name:
                user_language === 'en'
                  ? (professor?.professor_name_en ?? professor?.professor_name)
                  : professor?.professor_name,
            }
          }),
        )
        const subtitle: string = user_language === 'en'
          ? lec.title_en.replace(lec.common_title_en ?? '', '')
          : lec.title.replace(lec.common_title ?? '', '')
        const existing = Histories.find((h) => h.year === lec.year && h.semester === lec.semester)
        // year, semester가 이미 있는 경우 : 분반 (classNo)만 추가
        if (existing) {
          existing.classes.push({
            professors: professor_obj,
            classNo: lec.class_no,
            lectureId: lec.id,
            subtitle,
          })
          if (userTakenLectureIds.includes(lec.id)) {
            existing.myLectureId = lec.id
          }
          // year, semester가 없는 경우 : 새로 추가
        }
        else {
          Histories.push({
            year: lec.year,
            semester: lec.semester,
            classes: [
              {
                professors: professor_obj,
                classNo: lec.class_no,
                lectureId: lec.id,
                subtitle,
              },
            ],
            myLectureId: userTakenLectureIds.includes(lec.id) ? lec.id : null,
          })
        }
        // year, semester가 없는 경우 : 에러
      }
      else {
        throw new Error('Unexpected Error')
      }
    }

    return {
      id: course?.id,
      name: user_language === 'en' ? fallbackEmpty(course?.title_en, course?.title) : course?.title,
      code: course?.new_code,
      type: user_language === 'en' ? fallbackEmpty(course?.type_en, course?.type) : course?.type,
      department: {
        id: course?.subject_department.id,
        // db schema 상에서 name_en이 nullable : 없으면 한국어 이름 return 하도록
        name:
          user_language === 'en'
            ? fallbackEmpty(course?.subject_department.name_en, course?.subject_department.name)
            : course?.subject_department.name,
      },
      history: Histories,
      summary: course?.summury, // @Todo : 나중에 db 필드 summary로 바꾸기
      classDuration: lectures[0]?.num_classes,
      expDuration: lectures[0]?.num_labs,
      credit: lectures[0]?.credit,
      creditAU: lectures[0]?.credit_au,
    }
  }
}
