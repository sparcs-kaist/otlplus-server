import express from 'express'
import fs from 'fs'
import path from 'path'
import * as swaggerUi from 'swagger-ui-express'

import { createSwaggerViews, SWAGGER_VIEWS } from '../src/common/swagger/swagger-document'

const app = express()
const port = Number(process.env.SWAGGER_PREVIEW_PORT) || 8080
const swaggerJsonPath = path.join(process.cwd(), 'apps/server/docs/swagger.json')
const swaggerDocument = JSON.parse(fs.readFileSync(swaggerJsonPath, 'utf8'))
const swaggerViews = createSwaggerViews(swaggerDocument)

for (const { key } of SWAGGER_VIEWS) {
  app.get(`/specs/${key}.json`, (_request, response) => {
    response.json(swaggerViews[key])
  })
}

app.use(
  '/',
  swaggerUi.serve,
  swaggerUi.setup(null, {
    explorer: true,
    swaggerOptions: {
      'urls': SWAGGER_VIEWS.map(({ key, name }) => ({ name, url: `/specs/${key}.json` })),
      'urls.primaryName': 'V2 전체',
      'docExpansion': 'none',
    },
  }),
)

app.listen(port, () => {
  console.log(`Swagger UI preview: http://localhost:${port}`)
})
