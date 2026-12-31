import { BadRequestException, ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common'
import { session_userprofile } from '@prisma/client'

import { CustomblockRepository, LectureRepository, SemesterRepository, TimetableRepository } from '@otl/prisma-client'
import { ELecture } from '@otl/prisma-client/entities/ELecture'
import { ETimetable } from '@otl/prisma-client/entities/ETimetable'
import { ITimetableV2 } from '@otl/server-nest/common/interfaces/v2'

import { TimetablesService } from '../timetables.service'

import { TimetablesControllerV2 } from './timetables.controller'
import { TimetablesServiceV2 } from './timetables.service'

// Transaction isolation/rollback is covered by the repository integration test.
jest.mock('@nestjs-cls/transactional', () => ({ Transactional: () => () => undefined }))
jest.mock(
  '@otl/prisma-client',
  () => ({
    CustomblockRepository: class {},
    LectureRepository: class {},
    SemesterRepository: class {},
    TimetableRepository: class {},
  }),
  { virtual: true },
)
jest.mock('@otl/common/logger/logger', () => ({ __esModule: true, default: { error: jest.fn() } }))

const user = { id: 7 } as session_userprofile
const term = { year: 2026, semester: 3 }
const customInput = { block_name: 'Study', place: 'Library', day: 0, begin: 540, end: 600 }
const block = { id: 11, ...customInput }
const empty = {
  adds: { lectureIds: [], customBlocks: [] },
  deletes: { lectureIds: [], customBlockIds: [] },
  updates: { customBlocks: [] },
}

function lecture(id: number, day = 0, begin = 540, end = 600): ELecture.Details {
  return {
    id,
    ...term,
    common_title: '강의',
    common_title_en: 'Lecture',
    title: '강의',
    title_en: 'Lecture',
    subject_department: { id: 1, name: '학과', name_en: 'Department' },
    subject_lecture_professors: [],
    subject_examtime: [],
    subject_classtime: [
      {
        day,
        begin: new Date(Date.UTC(1970, 0, 1, 0, begin)),
        end: new Date(Date.UTC(1970, 0, 1, 0, end)),
      },
    ],
  } as unknown as ELecture.Details
}

function timetable(lectures: ELecture.Details[] = [], blocks = [block]): ETimetable.WithItems {
  return {
    id: 42,
    user_id: user.id,
    ...term,
    name: 'Saved',
    arrange_order: 0,
    timetable_timetable_lectures: lectures.map((subject_lecture) => ({ subject_lecture })),
    timetable_timetable_customblocks: blocks.map((block_custom_blocks) => ({ block_custom_blocks })),
  } as unknown as ETimetable.WithItems
}

function setup(current = timetable()) {
  const repo = {
    lockUserTimetables: jest.fn().mockResolvedValue(undefined),
    lockTimetable: jest.fn().mockResolvedValue(undefined),
    getTimeTableWithItemsById: jest.fn().mockResolvedValue(current),
    getTimeTableBasicById: jest.fn().mockResolvedValue(current),
    getTimeTableById: jest.fn().mockResolvedValue(current),
    getLecturesByIds: jest.fn().mockResolvedValue([]),
    getTimetableBasics: jest.fn().mockResolvedValue([current]),
    createTimetable: jest.fn().mockResolvedValue({ id: 43 }),
    addLectureToTimetable: jest.fn().mockResolvedValue(undefined),
    removeLectureFromTimetable: jest.fn().mockResolvedValue(undefined),
    getSharedTimetableForSemester: jest.fn().mockResolvedValue(null),
    setSharedTimetableSelection: jest.fn().mockResolvedValue(undefined),
    getHomeTimetable: jest.fn().mockResolvedValue(null),
    setHomeTimetable: jest.fn().mockResolvedValue(undefined),
    getLecturesWithClassTimes: jest.fn().mockResolvedValue([]),
  }
  const blocks = {
    getCustomblocksList: jest
      .fn()
      .mockResolvedValue(
        current.timetable_timetable_customblocks.map(({ block_custom_blocks }) => block_custom_blocks),
      ),
    createCustomblock: jest.fn().mockImplementation(async (data) => ({ id: 100, ...data })),
    addCustomblockToTimetable: jest.fn().mockResolvedValue(undefined),
    removeCustomblockFromTimetable: jest.fn().mockResolvedValue(undefined),
    updateCustomblock: jest.fn().mockImplementation(async (id, data) => ({ ...block, ...data, id })),
  }
  const lectures = { getTakenLecturesBySemester: jest.fn().mockResolvedValue([lecture(9)]) }
  const mq = { publishLectureNumUpdate: jest.fn().mockResolvedValue(undefined) }
  const service = new TimetablesServiceV2(
    repo as unknown as TimetableRepository,
    lectures as unknown as LectureRepository,
    mq,
    blocks as unknown as CustomblockRepository,
  )
  return { service, repo, blocks, lectures, mq }
}

describe('Timetable PATCH version routing', () => {
  it.each([1, 2])('routes V%s to only its matching service and response contract', async (version) => {
    const { service } = setup()
    const legacy = jest.spyOn(service, 'updateTimetableItemsForBuddyMigration')
    const current = jest.spyOn(service, 'updateTimetableItems')
    const controller = new TimetablesControllerV2(service)
    const body: ITimetableV2.UpdateItemsReqDtoV1 | ITimetableV2.UpdateItemsReqDtoV2 =
      version === 1
        ? { changes: [{ op: 'update', kind: 'custom', id: block.id, data: { place: block.place } }] }
        : { ...empty, updates: { customBlocks: [{ id: block.id, place: block.place }] } }
    const updated = { ...block, times: [{ day: block.day, begin: block.begin, end: block.end }] }

    await expect(controller.updateTimetableItems(user, 42, body, 'en')).resolves.toEqual(
      version === 1
        ? { timetableItems: [{ kind: 'custom', data: updated }], results: [{ index: 0, kind: 'custom', id: block.id }] }
        : { lectures: [], customBlocks: [updated] },
    )
    const [called, unused] = version === 1 ? [legacy, current] : [current, legacy]
    expect(called).toHaveBeenCalledTimes(1)
    expect(called).toHaveBeenCalledWith(user, body, 42, 'en')
    expect(unused).not.toHaveBeenCalled()
  })
})

describe('TimetablesServiceV2 unified items', () => {
  it.each([
    { begin: 540, end: 615 },
    { begin: 555, end: 645 },
    { begin: 552, end: 553 },
  ])('preserves lecture minutes $begin–$end on add and reload', async ({ begin, end }) => {
    const current = timetable([], [])
    const { service, repo } = setup(current)
    const added = lecture(14, 0, begin, end)
    repo.getLecturesByIds.mockResolvedValue([added])
    repo.getTimeTableWithItemsById.mockResolvedValueOnce(current).mockResolvedValue(timetable([added], []))

    const updated = await service.updateTimetableItems(
      user,
      {
        ...empty,
        adds: { lectureIds: [added.id], customBlocks: [] },
      },
      42,
      'en',
    )
    const reloaded = await service.getTimetable(42, user, 'en')

    for (const result of [updated, reloaded]) {
      expect(result.lectures[0].classes).toMatchObject([{ day: 0, begin, end }])
    }
  })

  it('writes a mixed V2 batch in delete, update, add order and returns the full timetable', async () => {
    const deletedBlock = { ...block, id: 12, day: 1 }
    const untouched = { ...block, id: 13, day: 2 }
    const current = timetable([lecture(12, 3), lecture(15, 6)], [block, deletedBlock, untouched])
    const { service, repo, blocks, mq } = setup(current)
    const moved = { ...block, day: 1 }
    const addedInput = { ...customInput, block_name: 'New', day: 3 }
    const added = { ...addedInput, id: 100 }
    const addedLecture = lecture(14)
    repo.getLecturesByIds.mockResolvedValue([addedLecture])
    repo.getTimeTableWithItemsById
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce(timetable([addedLecture, lecture(15, 6)], [untouched, moved, added]))

    await expect(
      service.updateTimetableItems(
        user,
        {
          adds: { lectureIds: [14], customBlocks: [{ ...addedInput, id: deletedBlock.id }] },
          deletes: { lectureIds: [12], customBlockIds: [12] },
          updates: { customBlocks: [{ id: block.id, day: 1 }] },
        },
        42,
        'en',
      ),
    ).resolves.toEqual({
      lectures: [expect.objectContaining({ id: 14 }), expect.objectContaining({ id: 15 })],
      customBlocks: [untouched, moved, added].map((data) => ({
        ...data,
        times: [{ day: data.day, begin: data.begin, end: data.end }],
      })),
    })

    expect(repo.removeLectureFromTimetable).toHaveBeenCalledWith(42, 12)
    expect(blocks.removeCustomblockFromTimetable).toHaveBeenCalledWith(42, 12)
    expect(blocks.updateCustomblock).toHaveBeenCalledWith(11, { day: 1, times: [{ day: 1, begin: 540, end: 600 }] })
    expect(repo.addLectureToTimetable).toHaveBeenCalledWith(42, 14)
    expect(blocks.createCustomblock).toHaveBeenCalledWith(addedInput)
    expect(blocks.addCustomblockToTimetable).toHaveBeenCalledWith(42, 100)
    const updateOrder = blocks.updateCustomblock.mock.invocationCallOrder[0]
    for (const remove of [repo.removeLectureFromTimetable, blocks.removeCustomblockFromTimetable]) {
      expect(remove.mock.invocationCallOrder[0]).toBeLessThan(updateOrder)
    }
    for (const add of [repo.addLectureToTimetable, blocks.createCustomblock, blocks.addCustomblockToTimetable]) {
      expect(add.mock.invocationCallOrder[0]).toBeGreaterThan(updateOrder)
    }
    expect(mq.publishLectureNumUpdate.mock.calls).toEqual([[12], [14]])
  })

  it('allows a V2 batch to swap occupied custom block times using the final composition', async () => {
    const second = { ...block, id: 12, day: 1 }
    const current = timetable([], [block, second])
    const { service, repo, blocks } = setup(current)
    repo.getTimeTableWithItemsById.mockResolvedValueOnce(current).mockResolvedValueOnce(
      timetable(
        [],
        [
          { ...block, day: 1 },
          { ...second, day: 0 },
        ],
      ),
    )
    await expect(
      service.updateTimetableItems(
        user,
        {
          ...empty,
          updates: {
            customBlocks: [
              { id: 12, day: 0 },
              { id: 11, day: 1 },
            ],
          },
        },
        42,
        'en',
      ),
    ).resolves.toEqual({
      lectures: [],
      customBlocks: expect.arrayContaining([
        { ...second, day: 0, times: [{ day: 0, begin: 540, end: 600 }] },
        { ...block, day: 1, times: [{ day: 1, begin: 540, end: 600 }] },
      ]),
    })
    expect(blocks.updateCustomblock).toHaveBeenCalledTimes(2)
  })

  it('rejects a V2 batch with a later missing custom block before writing earlier edits', async () => {
    const { service, blocks } = setup()
    await expect(
      service.updateTimetableItems(
        user,
        {
          ...empty,
          updates: {
            customBlocks: [
              { id: 11, place: 'Changed' },
              { id: 99, place: 'Missing' },
            ],
          },
        },
        42,
        'en',
      ),
    ).rejects.toBeInstanceOf(NotFoundException)
    expect(blocks.updateCustomblock).not.toHaveBeenCalled()
  })

  it('rejects a V2 batch with a later lecture collision before writing earlier edits', async () => {
    const { service, blocks } = setup(timetable([lecture(20, 2)], [block, { ...block, id: 12, day: 1 }]))
    await expect(
      service.updateTimetableItems(
        user,
        {
          ...empty,
          updates: {
            customBlocks: [
              { id: 11, place: 'Changed' },
              { id: 12, day: 2 },
            ],
          },
        },
        42,
        'en',
      ),
    ).rejects.toBeInstanceOf(ConflictException)
    expect(blocks.updateCustomblock).not.toHaveBeenCalled()
  })

  it('rejects V2 custom-block edits to another user’s timetable', async () => {
    const { service, blocks } = setup({ ...timetable(), user_id: 8 })
    await expect(
      service.updateTimetableItems(
        user,
        {
          ...empty,
          updates: { customBlocks: [{ id: 11, block_name: 'Renamed' }] },
        },
        42,
        'en',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException)
    expect(blocks.updateCustomblock).not.toHaveBeenCalled()
  })

  it('dispatches every kind/operation and preserves result order in a mixed batch', async () => {
    const { service, repo, blocks, mq } = setup(timetable([lecture(11)], [block, { ...block, id: 12, day: 1 }]))
    repo.getLecturesByIds.mockResolvedValue([lecture(13, 2)])
    const addedBlock = { ...customInput, day: 3 }
    const result = await service.updateTimetableItemsForBuddyMigration(
      user,
      {
        changes: [
          { op: 'add', kind: 'lecture', lectureId: 13 },
          { op: 'add', kind: 'custom', data: addedBlock },
          { op: 'remove', kind: 'lecture', id: 11 },
          { op: 'remove', kind: 'custom', id: 11 },
          { op: 'update', kind: 'custom', id: 12, data: { day: 4 } },
        ],
      },
      42,
      'en',
    )

    expect(repo.getLecturesByIds).toHaveBeenCalledWith([13])
    expect(repo.addLectureToTimetable).toHaveBeenCalledWith(42, 13)
    expect(blocks.createCustomblock).toHaveBeenCalledWith(addedBlock)
    expect(blocks.addCustomblockToTimetable).toHaveBeenCalledWith(42, 100)
    expect(repo.removeLectureFromTimetable).toHaveBeenCalledWith(42, 11)
    expect(blocks.removeCustomblockFromTimetable).toHaveBeenCalledWith(42, 11)
    expect(blocks.updateCustomblock).toHaveBeenCalledWith(12, { day: 4, times: [{ day: 4, begin: 540, end: 600 }] })
    expect(result.results).toEqual([
      { index: 0, kind: 'lecture', id: 13 },
      { index: 1, kind: 'custom', id: 100 },
      { index: 2, kind: 'lecture', id: 11 },
      { index: 3, kind: 'custom', id: 11 },
      { index: 4, kind: 'custom', id: 12 },
    ])
    expect(mq.publishLectureNumUpdate.mock.calls).toEqual([[13], [11]])
  })

  it('checks collisions against the final state when a batch replaces a lecture with a block', async () => {
    const { service, repo, blocks } = setup(timetable([lecture(11)], []))
    const result = await service.updateTimetableItemsForBuddyMigration(
      user,
      {
        changes: [
          { op: 'add', kind: 'custom', data: customInput },
          { op: 'remove', kind: 'lecture', id: 11 },
        ],
      },
      42,
      'en',
    )

    expect(repo.removeLectureFromTimetable).toHaveBeenCalledWith(42, 11)
    expect(blocks.addCustomblockToTimetable).toHaveBeenCalledWith(42, 100)
    expect(result.results).toEqual([
      { index: 0, kind: 'custom', id: 100 },
      { index: 1, kind: 'lecture', id: 11 },
    ])
  })

  it('distinguishes a lecture and a custom block that have the same numeric ID', async () => {
    const { service, repo, blocks } = setup(timetable([lecture(11)]))
    await service.updateTimetableItemsForBuddyMigration(
      user,
      {
        changes: [
          { op: 'remove', kind: 'lecture', id: 11 },
          { op: 'remove', kind: 'custom', id: 11 },
        ],
      },
      42,
      'en',
    )

    expect(repo.removeLectureFromTimetable).toHaveBeenCalledWith(42, 11)
    expect(blocks.removeCustomblockFromTimetable).toHaveBeenCalledWith(42, 11)
  })

  it('allows a metadata edit despite an existing lecture/block overlap', async () => {
    const { service, blocks } = setup(timetable([lecture(11)]))
    await service.updateTimetableItemsForBuddyMigration(
      user,
      {
        changes: [{ op: 'update', kind: 'custom', id: 11, data: { block_name: 'Renamed' } }],
      },
      42,
      'en',
    )

    expect(blocks.updateCustomblock).toHaveBeenCalledWith(11, expect.objectContaining({ block_name: 'Renamed' }))
  })

  it.each(['lecture', 'custom'] as const)('rejects a new %s overlapping the other kind before writes', async (kind) => {
    const { service, repo, blocks } = setup(kind === 'lecture' ? timetable() : timetable([lecture(12)], []))
    repo.getLecturesByIds.mockResolvedValue([lecture(12)])
    const change =
      kind === 'lecture' ? { op: 'add' as const, kind, lectureId: 12 } : { op: 'add' as const, kind, data: customInput }

    await expect(
      service.updateTimetableItemsForBuddyMigration(user, { changes: [change] }, 42, 'en'),
    ).rejects.toBeInstanceOf(ConflictException)
    expect(repo.addLectureToTimetable).not.toHaveBeenCalled()
    expect(blocks.createCustomblock).not.toHaveBeenCalled()
  })

  it('allows unrelated additions while keeping a legacy overlap', async () => {
    const { service, blocks } = setup(timetable([lecture(12)]))
    await service.updateTimetableItemsForBuddyMigration(
      user,
      {
        changes: [{ op: 'add', kind: 'custom', data: { ...customInput, day: 1 } }],
      },
      42,
      'en',
    )

    expect(blocks.createCustomblock).toHaveBeenCalledTimes(1)
  })

  it('rejects edits to another user’s timetable', async () => {
    const { service, blocks } = setup({ ...timetable(), user_id: 8 })
    await expect(
      service.updateTimetableItemsForBuddyMigration(
        user,
        {
          changes: [{ op: 'remove', kind: 'custom', id: 11 }],
        },
        42,
        'en',
      ),
    ).rejects.toBeInstanceOf(ForbiddenException)
    expect(blocks.removeCustomblockFromTimetable).not.toHaveBeenCalled()
  })

  it('rejects lectures from another semester', async () => {
    const { service, repo } = setup(timetable([], []))
    repo.getLecturesByIds.mockResolvedValue([{ ...lecture(12), semester: 1 }])
    await expect(
      service.updateTimetableItemsForBuddyMigration(
        user,
        {
          changes: [{ op: 'add', kind: 'lecture', lectureId: 12 }],
        },
        42,
        'en',
      ),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(repo.addLectureToTimetable).not.toHaveBeenCalled()
  })
})

describe('TimetablesServiceV2 clone compatibility', () => {
  it('clones overlapping contents using new custom block rows without selecting it for home', async () => {
    const { service, repo, blocks } = setup(timetable([lecture(11)]))
    await expect(service.createTimetable(user, { ...term, sourceTimetableId: 42 }, 'en')).resolves.toEqual({ id: 43 })
    expect(blocks.createCustomblock).toHaveBeenCalledWith({ ...customInput, times: [{ day: 0, begin: 540, end: 600 }] })
    expect(blocks.addCustomblockToTimetable).toHaveBeenCalledWith(43, 100)
    expect(blocks.addCustomblockToTimetable).not.toHaveBeenCalledWith(43, 11)
    expect(repo.setHomeTimetable).not.toHaveBeenCalled()
  })

  it('still creates an empty timetable with the old body', async () => {
    const { service, blocks } = setup()
    await expect(service.createTimetable(user, { ...term, lectureIds: [] }, 'en')).resolves.toEqual({ id: 43 })
    expect(blocks.createCustomblock).not.toHaveBeenCalled()
  })

  it.each([{ user_id: 8 }, { semester: 1 }])('rejects cloning an inaccessible source: %o', async (override) => {
    const { service, repo } = setup({ ...timetable(), ...override })
    await expect(service.createTimetable(user, { ...term, sourceTimetableId: 42 }, 'en')).rejects.toThrow()
    expect(repo.createTimetable).not.toHaveBeenCalled()
  })

  it('rejects ambiguous clone and lecture-list arguments', async () => {
    const { service, repo } = setup()
    await expect(
      service.createTimetable(user, { ...term, sourceTimetableId: 42, lectureIds: [] }, 'en'),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(repo.createTimetable).not.toHaveBeenCalled()
  })
})

describe('TimetablesServiceV2 home selection', () => {
  it('falls back to enrolled lectures when there are no saved timetables', async () => {
    const { service, repo, lectures } = setup()
    repo.getHomeTimetable.mockResolvedValue(null)
    const result = await service.getHomeTimetable(user, term, 'en')
    expect(result).toMatchObject({ timetableType: 'scholar', timetableId: null, ...term })
    expect(result.lectures).toEqual([expect.objectContaining({ id: 9 })])
    expect(result.customBlocks).toEqual([])
    expect(result).not.toHaveProperty('timetableItems')
    expect(lectures.getTakenLecturesBySemester).toHaveBeenCalledWith(user.id, term.year, term.semester)
  })

  it('returns a selected custom-only timetable without changing actual enrollment', async () => {
    const { service, repo, lectures } = setup()
    repo.getHomeTimetable.mockResolvedValue({ id: 42 })
    const result = await service.getHomeTimetable(user, term, 'en')
    expect(result).toMatchObject({ timetableType: 'timetable', timetableId: 42, name: 'Saved', ...term, lectures: [] })
    expect(result.customBlocks).toEqual([{ ...block, times: [{ day: 0, begin: 540, end: 600 }] }])
    expect(result).not.toHaveProperty('timetableItems')
    expect(lectures.getTakenLecturesBySemester).not.toHaveBeenCalled()
  })

  it.each([{ user_id: 8 }, { semester: 1 }])('rejects selecting an inaccessible timetable: %o', async (override) => {
    const { service, repo } = setup({ ...timetable(), ...override })
    await expect(service.setHomeTimetable(user, { ...term, timetableId: 42 })).rejects.toThrow()
    expect(repo.setHomeTimetable).not.toHaveBeenCalled()
  })

  it('changes only the requested user/semester selection and returns metadata without reading contents', async () => {
    const { service, repo, lectures } = setup()
    await expect(service.setHomeTimetable(user, { ...term, timetableId: 42 })).resolves.toEqual({
      ...term,
      timetableId: 42,
      timetableType: 'timetable',
      name: 'Saved',
    })
    expect(repo.setHomeTimetable).toHaveBeenCalledWith(user.id, term.year, term.semester, 42)
    expect(repo.getHomeTimetable).not.toHaveBeenCalled()
    expect(repo.getTimeTableWithItemsById).not.toHaveBeenCalled()
    expect(lectures.getTakenLecturesBySemester).not.toHaveBeenCalled()
  })
})

describe('multi-time custom blocks', () => {
  it.each(['v1 items', 'v2 items', 'custom block'])(
    'accepts the reported two-day block update through %s and rejects a new Tuesday conflict',
    async (endpoint) => {
      const data = {
        block_name: 'dsa',
        place: 'da',
        day: 0,
        begin: 1080,
        end: 1290,
        times: [
          { day: 0, begin: 1080, end: 1290 },
          { day: 1, begin: 1080, end: 1290 },
        ],
      }
      const original = { ...data, id: 4, times: [data.times[0]] }
      const patch = (service: TimetablesServiceV2) => {
        if (endpoint === 'v1 items')
          return service.updateTimetableItemsForBuddyMigration(
            user,
            {
              changes: [{ op: 'update', kind: 'custom', id: 4, data }],
            },
            42,
            'en',
          )
        if (endpoint === 'v2 items')
          return service.updateTimetableItems(
            user,
            {
              ...empty,
              updates: { customBlocks: [{ id: 4, ...data }] },
            },
            42,
            'en',
          )
        return service.updateCustomblock(42, 4, data, user)
      }
      for (const hasTuesdayConflict of [false, true]) {
        const classes = [lecture(12, 0, 1080, 1290), ...(hasTuesdayConflict ? [lecture(13, 1, 1200, 1260)] : [])]
        const current = timetable(classes, [original])
        const { service, repo, blocks } = setup(current)
        repo.getLecturesWithClassTimes.mockResolvedValue(current.timetable_timetable_lectures)
        if (hasTuesdayConflict) {
          await expect(patch(service)).rejects.toBeInstanceOf(ConflictException)
          expect(blocks.updateCustomblock).not.toHaveBeenCalled()
        } else {
          await expect(patch(service)).resolves.toBeDefined()
          expect(blocks.updateCustomblock).toHaveBeenCalledWith(4, data)
        }
      }
    },
  )

  it('preserves an old overlap but rejects new collisions through the standalone v1 service', async () => {
    const retained = { day: block.day, begin: block.begin, end: block.end }
    const appended = { ...retained, day: 1 }
    const current = timetable([lecture(11)], [block, { ...block, id: 12, day: 2 }])
    const { repo, lectures, blocks, mq } = setup(current)
    repo.getLecturesWithClassTimes.mockResolvedValue(current.timetable_timetable_lectures)
    const service = new TimetablesService(
      repo as unknown as TimetableRepository,
      lectures as unknown as LectureRepository,
      {} as SemesterRepository,
      blocks as unknown as CustomblockRepository,
      mq,
    )
    await expect(service.updateCustomblock(42, block.id, { times: [retained, appended] }, user)).resolves.toEqual({
      ...block,
      times: [retained, appended],
    })
    for (const times of [
      [{ ...retained, begin: 570 }, appended],
      [retained, { ...appended, day: 2 }],
    ]) {
      await expect(service.updateCustomblock(42, block.id, { times }, user)).rejects.toBeInstanceOf(ConflictException)
    }
    await expect(
      service.updateCustomblock(42, block.id, { times: [retained, { ...retained, begin: 570 }] }, user),
    ).rejects.toBeInstanceOf(BadRequestException)
    expect(blocks.updateCustomblock).toHaveBeenCalledTimes(1)
  })

  const times = [
    { day: 0, begin: 540, end: 600 },
    { day: 2, begin: 720, end: 780 },
  ]
  const grouped = { ...block, times }

  it('checks every occurrence when adding either a lecture or a custom block', async () => {
    const custom = setup(timetable([lecture(9, 2, 720, 780)], []))
    await expect(
      custom.service.updateTimetableItemsForBuddyMigration(
        user,
        {
          changes: [{ op: 'add', kind: 'custom', data: { block_name: 'Study', place: '', times } }],
        },
        42,
        'en',
      ),
    ).rejects.toBeInstanceOf(ConflictException)
    const nextLecture = setup(timetable([], [grouped]))
    nextLecture.repo.getLecturesByIds.mockResolvedValue([lecture(9, 2, 720, 780)])
    await expect(
      nextLecture.service.updateTimetableItemsForBuddyMigration(
        user,
        {
          changes: [{ op: 'add', kind: 'lecture', lectureId: 9 }],
        },
        42,
        'en',
      ),
    ).rejects.toBeInstanceOf(ConflictException)
    expect(custom.blocks.createCustomblock).not.toHaveBeenCalled()
    expect(nextLecture.repo.addLectureToTimetable).not.toHaveBeenCalled()
  })

  it('preserves all times through legacy metadata and first-time updates', async () => {
    const { service, blocks } = setup(timetable([], [grouped]))
    await service.updateCustomblock(42, block.id, { block_name: 'Renamed' }, user)
    expect(blocks.updateCustomblock).toHaveBeenLastCalledWith(block.id, { block_name: 'Renamed', times })
    await service.updateCustomblock(42, block.id, { begin: 570 }, user)
    expect(blocks.updateCustomblock).toHaveBeenLastCalledWith(block.id, {
      begin: 570,
      times: [{ ...times[0], begin: 570 }, times[1]],
    })
  })

  it('rejects a legacy first-time edit overlapping another occurrence in the same block', async () => {
    const sameDay = { ...grouped, times: [times[0], { ...times[1], day: 0 }] }
    const { service, blocks } = setup(timetable([], [sameDay]))
    await expect(service.updateCustomblock(42, block.id, { end: 750 }, user)).rejects.toBeInstanceOf(
      BadRequestException,
    )
    expect(blocks.updateCustomblock).not.toHaveBeenCalled()
  })

  it('checks a replacement second occurrence against other blocks', async () => {
    const { service, blocks } = setup(timetable([], [grouped, { ...block, id: 12, day: 4 }]))
    await expect(
      service.updateTimetableItemsForBuddyMigration(
        user,
        {
          changes: [
            { op: 'update', kind: 'custom', id: block.id, data: { times: [times[0], { ...times[0], day: 4 }] } },
          ],
        },
        42,
        'en',
      ),
    ).rejects.toBeInstanceOf(ConflictException)
    expect(blocks.updateCustomblock).not.toHaveBeenCalled()
  })

  it('clones all times without child row identifiers and returns them in the home response', async () => {
    const { service, blocks, repo } = setup(timetable([], [grouped]))
    await service.createTimetable(user, { ...term, sourceTimetableId: 42 }, 'en')
    expect(blocks.createCustomblock).toHaveBeenCalledWith({ ...customInput, times })
    repo.getHomeTimetable.mockResolvedValue({ id: 42 })
    expect((await service.getHomeTimetable(user, term, 'en')).customBlocks).toEqual([grouped])
  })
})

describe('friend sharing selection', () => {
  it('defaults to enrollment and switches shared source independently of home selection', async () => {
    const { service, repo, lectures } = setup()
    await expect(service.getSharedTimetable(user, term, 'en')).resolves.toMatchObject({
      ...term,
      timetableId: null,
      timetableType: 'scholar',
      lectures: [{ id: 9 }],
      customBlocks: [],
    })
    repo.getSharedTimetableForSemester.mockClear()
    lectures.getTakenLecturesBySemester.mockClear()
    await expect(service.setSharedTimetable(user, { ...term, timetableId: 42 }, 'en')).resolves.toEqual({
      ...term,
      timetableId: 42,
      timetableType: 'timetable',
      name: 'Saved',
    })
    expect(repo.setSharedTimetableSelection).toHaveBeenCalledWith(user.id, 2026, 3, 42)
    await expect(service.setSharedTimetable(user, { ...term, timetableId: null }, 'en')).resolves.toEqual({
      ...term,
      timetableId: null,
      timetableType: 'scholar',
      name: 'Enrolled timetable',
    })
    expect(repo.setSharedTimetableSelection).toHaveBeenLastCalledWith(user.id, 2026, 3, null)
    expect(repo.setHomeTimetable).not.toHaveBeenCalled()
    expect(repo.getSharedTimetableForSemester).not.toHaveBeenCalled()
    expect(repo.getTimeTableWithItemsById).not.toHaveBeenCalled()
    expect(lectures.getTakenLecturesBySemester).not.toHaveBeenCalled()
  })

  it.each([{ year: 2025 }, { semester: 1 }, { user_id: 999 }])('rejects wrong term or owner: %j', async (changes) => {
    const { service, repo } = setup({ ...timetable(), ...changes })
    await expect(service.setSharedTimetable(user, { ...term, timetableId: 42 }, 'en')).rejects.toThrow()
    expect(repo.setSharedTimetableSelection).not.toHaveBeenCalled()
  })
})

it('returns main and shared flags with the own timetable list without loading items', async () => {
  const { service, repo } = setup({ ...timetable(), is_main: true, is_shared: false })
  await expect(service.getTimetables(user, term)).resolves.toMatchObject({
    timetables: [{ id: 42, ...term, isMain: true, isShared: false }],
  })
  expect(repo.getTimetableBasics).toHaveBeenCalledWith(user, term.year, term.semester)
  expect(repo.getTimeTableWithItemsById).not.toHaveBeenCalled()
})
