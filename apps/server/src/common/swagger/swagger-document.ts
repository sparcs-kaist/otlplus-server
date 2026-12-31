const HTTP_METHODS = new Set(['get', 'post', 'put', 'patch', 'delete', 'options', 'head', 'trace'])
const CLIENT_TAGS = new Set(['V1 전체', 'V2 전체', 'App 전용', 'Internal'])

export const SWAGGER_VIEWS = [
  { key: 'all', name: '기능별 전체' },
  { key: 'v1', name: 'V1 전체', clientTag: 'V1 전체' },
  { key: 'v2', name: 'V2 전체', clientTag: 'V2 전체' },
  { key: 'app', name: 'App 전용', clientTag: 'App 전용' },
  { key: 'internal', name: 'Internal', clientTag: 'Internal' },
] as const

type SwaggerViewKey = (typeof SWAGGER_VIEWS)[number]['key']

interface OpenApiOperation {
  tags?: string[]
  [key: string]: unknown
}

interface OpenApiDocument {
  tags?: { name: string, description?: string }[]
  paths?: Record<string, Record<string, OpenApiOperation>>
  [key: string]: unknown
}

function createSwaggerView(source: OpenApiDocument, clientTag?: string): OpenApiDocument {
  const document = JSON.parse(JSON.stringify(source)) as OpenApiDocument
  const usedTags = new Set<string>()

  for (const [path, pathItem] of Object.entries(document.paths ?? {})) {
    for (const [method, operation] of Object.entries(pathItem)) {
      if (!HTTP_METHODS.has(method)) continue

      if (clientTag && !operation.tags?.includes(clientTag)) {
        delete pathItem[method]
        continue
      }
      operation.tags = operation.tags?.filter((tag) => !CLIENT_TAGS.has(tag))
      operation.tags?.forEach((tag) => usedTags.add(tag))
    }

    if (!Object.keys(pathItem).some((method) => HTTP_METHODS.has(method))) {
      delete document.paths?.[path]
    }
  }
  document.tags = document.tags?.filter(({ name }) => usedTags.has(name))

  return document
}

export function createSwaggerViews(source: OpenApiDocument): Record<SwaggerViewKey, OpenApiDocument> {
  return Object.fromEntries(
    SWAGGER_VIEWS.map((view) => [
      view.key,
      createSwaggerView(source, 'clientTag' in view ? view.clientTag : undefined),
    ]),
  ) as Record<SwaggerViewKey, OpenApiDocument>
}
