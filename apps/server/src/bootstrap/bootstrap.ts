import {
  HttpException, HttpStatus, ValidationPipe, VersioningType,
} from '@nestjs/common'
import { NestFactory } from '@nestjs/core'
import * as Sentry from '@sentry/nestjs'
import cookieParser from 'cookie-parser'
import csrf from 'csurf'
import { json, Request, Response } from 'express'
import session from 'express-session'
import fs from 'fs'
import { join } from 'path'
import * as swaggerUi from 'swagger-ui-express'

import { AgreementType } from '@otl/common/enum/agreement'
import {
  HttpExceptionFilter,
  redactFriendInviteRequest,
  UnexpectedExceptionFilter,
} from '@otl/common/exception/exception.filter'

import { PrismaService } from '@otl/prisma-client'

import { AppModule } from '../app.module'
import { createSwaggerViews, SWAGGER_VIEWS } from '../common/swagger/swagger-document'
import settings from '../settings'

function initializeDB(prismaService: PrismaService) {
  const agreementTypes = Object.values(AgreementType)
  Promise.all(
    agreementTypes.map(async (type) => {
      await prismaService.agreement.upsert({
        where: { name: type },
        update: {},
        create: {
          name: type,
        },
      })
    }),
  )
    .then(() => {
      console.log('DB initialized')
    })
    .catch((error) => {
      console.error('Error initializing DB:', error)
    })
}

async function bootstrap() {
  Sentry.init({
    dsn: settings().getSentryConfig().dsn as string,
    // Add Tracing by setting tracesSampleRate
    // We recommend adjusting this value in production
    tracesSampleRate: 1.0,
    beforeSend(event, hint) {
      const error = hint?.originalException
      if (
        error instanceof HttpException
        && (error.getStatus() === HttpStatus.UNAUTHORIZED || error.getStatus() === HttpStatus.NOT_FOUND)
      ) {
        return null
      }
      return redactFriendInviteRequest(event)
    },
    beforeSendTransaction: redactFriendInviteRequest,
  })

  const app = await NestFactory.create(AppModule)

  app.enableVersioning({
    type: VersioningType.URI,
  })
  app.enableCors(settings().getCorsConfig())
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      // forbidNonWhitelisted: true,
      transform: true,
    }),
  )

  app.use(
    session({
      secret: 'p@ssw0rd',
      resave: false,
      saveUninitialized: false,
    }),
  )
  app.use(cookieParser())
  app.use(
    '/',
    csrf({
      cookie: { key: 'csrftoken' },
      ignoreMethods: ['GET', 'HEAD', 'OPTIONS', 'DELETE', 'PATCH', 'PUT', 'POST'],
    }),
  )
  const swaggerJsonPath = join(__dirname, '..', '..', 'docs', 'swagger.json')
  const swaggerDocument = JSON.parse(fs.readFileSync(swaggerJsonPath, 'utf-8'))
  if (process.env.NODE_ENV !== 'prod') {
    const swaggerViews = createSwaggerViews(swaggerDocument)
    for (const { key } of SWAGGER_VIEWS) {
      app.use(`/api/docs/specs/${key}.json`, (_request: Request, response: Response) => {
        response.json(swaggerViews[key])
      })
    }
    app.use(
      '/api/docs',
      swaggerUi.serve,
      swaggerUi.setup(null, {
        explorer: true,
        swaggerOptions: {
          'urls': SWAGGER_VIEWS.map(({ key, name }) => ({
            name,
            url: `/api/docs/specs/${key}.json`,
          })),
          'urls.primaryName': 'V2 전체',
          'withCredentials': true,
          'docExpansion': 'none',
        },
      }),
    )
  }

  app.use('/api/sync', json({ limit: '50mb' }))
  app.use(json({ limit: '100kb' }))
  app.useGlobalFilters(new UnexpectedExceptionFilter(), new HttpExceptionFilter<HttpException>())
  initializeDB(app.get(PrismaService))
  app.enableShutdownHooks()
  return app.listen(8000)
}

bootstrap()
  .then(() => console.log('Nest Ready'))
  .catch((error) => console.log(error))
