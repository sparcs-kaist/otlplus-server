import { SetMetadata } from '@nestjs/common'

export const API_CLIENT_VERSIONS_KEY = 'apiClientVersions'

export const API_CLIENT_VERSION = {
  V1: 'v1',
  V2: 'v2',
  App: 'app',
  Internal: 'internal',
} as const

export type ApiClientVersion = (typeof API_CLIENT_VERSION)[keyof typeof API_CLIENT_VERSION]

export const ApiClientVersions = (...versions: ApiClientVersion[]) => SetMetadata(API_CLIENT_VERSIONS_KEY, versions)
