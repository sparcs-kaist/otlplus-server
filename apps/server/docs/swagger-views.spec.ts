import { readFileSync } from 'fs'
import path from 'path'

import { createSwaggerViews } from '../src/common/swagger/swagger-document'

const document = JSON.parse(readFileSync(path.join(__dirname, 'swagger.json'), 'utf8'))
const views = createSwaggerViews(document)

it('creates a feature-only view without duplicated client tags', () => {
  expect(views.all.paths?.['/api/courses'].get.tags).toEqual(['Courses'])
  expect(views.all.paths?.['/api/v2/courses'].get.tags).toEqual(['Courses'])
  expect(views.all.paths?.['/session/login'].get.tags).toEqual(['Authentication'])
  expect(views.all.tags?.map(({ name }) => name)).not.toEqual(
    expect.arrayContaining(['V1 전체', 'V2 전체', 'App 전용', 'Internal']),
  )
})

it('provides an app-only view', () => {
  expect(views.app.paths).toHaveProperty('/device')
  expect(views.app.paths).toHaveProperty('/device/user')
  expect(views.app.paths).not.toHaveProperty('/api/courses')
  expect(views.app.paths?.['/device'].post.tags).toEqual(['Account'])
  expect(views.app.tags?.map(({ name }) => name)).toEqual(['Account'])
})

it('filters version views while retaining APIs shared by both clients', () => {
  expect(views.v1.paths).toHaveProperty('/api/courses')
  expect(views.v1.paths).not.toHaveProperty('/api/v2/courses')
  expect(views.v1.paths).toHaveProperty('/session/login')

  expect(views.v2.paths).not.toHaveProperty('/api/courses')
  expect(views.v2.paths).toHaveProperty('/api/v2/courses')
  expect(views.v2.paths).toHaveProperty('/session/login')
  expect(views.v2.tags?.map(({ name }) => name)).not.toContain('Planners')
})

it('isolates internal operations', () => {
  expect(views.internal.paths).toHaveProperty('/api/sync/scholarDB')
  expect(views.internal.paths).not.toHaveProperty('/api/courses')
  expect(views.internal.paths?.['/api/sync/scholarDB'].post.tags).toEqual(['Operations'])
  expect(views.internal.tags?.map(({ name }) => name)).toEqual(['Notifications', 'Operations'])
})
