import { readFileSync } from 'fs'
import path from 'path'

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete']
const CLIENT_TAGS = ['V1 전체', 'V2 전체', 'App 전용', 'Internal']

it.each(['docs', 'src'])('groups every operation by client version and feature in %s/swagger.json', (directory) => {
  const document = JSON.parse(readFileSync(path.join(__dirname, '..', directory, 'swagger.json'), 'utf8'))
  const declaredTags = document.tags.map((tag: { name: string }) => tag.name)

  expect(declaredTags.slice(0, 4)).toEqual(CLIENT_TAGS)

  for (const pathItem of Object.values(document.paths) as Record<string, any>[]) {
    for (const method of HTTP_METHODS) {
      const operation = pathItem[method]
      if (!operation) continue

      expect(operation.tags).toEqual(
        expect.arrayContaining([expect.stringMatching(/^(V1 전체|V2 전체|App 전용|Internal)$/)]),
      )
      expect(operation.tags.some((tag: string) => !CLIENT_TAGS.includes(tag))).toBe(true)
      expect(operation.tags).not.toContain('default')
    }
  }

  expect(document.paths['/session/login'].get.tags).toEqual(['V1 전체', 'V2 전체', 'Authentication'])
  expect(document.paths['/api/courses'].get.tags).toEqual(['V1 전체', 'Courses'])
  expect(document.paths['/api/v2/courses'].get.tags).toEqual(['V2 전체', 'Courses'])
  expect(document.paths['/api/sync/scholarDB'].post.tags).toEqual(['Internal', 'Operations'])
})
