// The /v1 route table. The gateway dispatches from it and the OpenAPI document
// is generated from it, so a route cannot exist without being documented and
// the document cannot describe a route that does not exist.

import type { JsonObject } from '@developing-country/domain/json'
import { DEFAULT_MONTHLY_QUOTA, RATE_LIMITS } from '../developer/limits'
import {
  DATASETS_DEFAULT_LIMIT,
  DATASETS_MAX_LIMIT,
  ROWS_DEFAULT_LIMIT,
  ROWS_MAX_LIMIT,
  getDataset,
  getRows,
  getRowsCsv,
  listDatasets,
  type CoreResponse,
  type HandlerContext,
} from './datasets'
import { AGGREGATE_MAX_ROWS, FEATURES_DEFAULT_LIMIT, FEATURES_MAX_LIMIT, getAggregate, getFeatures, listChanges } from './extras'
import { PROBLEMS } from './problem'

export const API_VERSION = '1.0.0'
export const DOCS_PATH = '/v1/docs'
export const OPENAPI_PATH = '/v1/openapi.json'
export const PORTAL_URL = 'https://explore.developing-country.org/developers'

interface Parameter {
  name: string
  in: 'path' | 'query'
  required?: boolean
  description: string
  schema: JsonObject
  example?: string | number
}

export interface Route {
  /** Stable id used in usage metering, e.g. `datasets.rows`. */
  id: string
  path: string
  summary: string
  description: string
  /** Served without a key. */
  public?: boolean
  /** Set when a route is on its way out: adds `Deprecation`, `Sunset` and a successor link to every response. */
  deprecated?: { since: string; sunset: string; successor?: string }
  parameters: Parameter[]
  /** Media type -> schema name (JSON) or null (non-JSON body). */
  produces: Record<string, string | null>
  handler: (ctx: HandlerContext) => Promise<CoreResponse>
}

const limitParam = (fallback: number, max: number): Parameter => ({
  name: 'limit',
  in: 'query',
  description: `Rows per page. Default ${fallback}, at most ${max}.`,
  schema: { type: 'integer', minimum: 1, maximum: max, default: fallback },
})
const offsetParam = (max: number): Parameter => ({
  name: 'offset',
  in: 'query',
  description: 'Rows to skip. Follow `links.next` instead of computing it.',
  schema: { type: 'integer', minimum: 0, maximum: max, default: 0 },
})
const datasetId: Parameter = {
  name: 'id',
  in: 'path',
  required: true,
  description: 'Dataset id, as listed by `/v1/datasets`.',
  schema: { type: 'string', pattern: '^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$' },
  example: 'ccpi-monthly',
}
const rowParameters: Parameter[] = [
  datasetId,
  {
    name: '{field}',
    in: 'query',
    description:
      'Filter on any field of the dataset. `?district=Colombo` keeps equal rows, `?district=Colombo,Gampaha` keeps any of several, `?year.gte=2020&year.lte=2024` keeps a range (both ends included). At most 8 filters.',
    schema: { type: 'string' },
    example: 'year.gte=2020',
  },
  { name: 'fields', in: 'query', description: 'Comma-separated field ids to return, in that order. Default: every field. Rows then carry only those fields.', schema: { type: 'string' }, example: 'period,headline_index' },
  { name: 'sort', in: 'query', description: 'Comma-separated field ids to sort by. A leading `-` sorts descending.', schema: { type: 'string' }, example: '-period' },
  limitParam(ROWS_DEFAULT_LIMIT, ROWS_MAX_LIMIT),
  offsetParam(ROWS_MAX_LIMIT),
  { name: 'version', in: 'query', description: 'Pin a Dataset Version (scheduled sources only), from `meta.version`.', schema: { type: 'string' } },
]

export const ROUTES: Route[] = [
  {
    id: 'index',
    path: '/v1',
    public: true,
    summary: 'API index',
    description: 'Links to the catalogue, the reference and the developer portal. No key needed.',
    parameters: [],
    produces: { 'application/json': 'Index' },
    handler: async (ctx) => ({
      contentType: 'application/json; charset=utf-8',
      body: JSON.stringify({
        data: { name: 'developing-country.org data API', version: API_VERSION },
        links: {
          self: `${ctx.origin}/v1`,
          datasets: `${ctx.origin}/v1/datasets`,
          openapi: `${ctx.origin}${OPENAPI_PATH}`,
          docs: `${ctx.origin}${DOCS_PATH}`,
          agent_guide: `${ctx.origin}/v1/llms.txt`,
          keys: PORTAL_URL,
        },
      }),
    }),
  },
  {
    id: 'datasets.list',
    path: '/v1/datasets',
    summary: 'List datasets',
    description: 'The catalogue: every Indicator Table and every spatial dataset with a public file, each with its publisher and licence.',
    parameters: [
      { name: 'q', in: 'query', description: 'Keep datasets whose id, title or description contains this text.', schema: { type: 'string' }, example: 'price' },
      { name: 'kind', in: 'query', description: '`table` or `spatial`.', schema: { type: 'string', enum: ['table', 'spatial'] } },
      { name: 'publisher', in: 'query', description: 'Publisher id, for example `sri-lanka-dcs`.', schema: { type: 'string' } },
      { name: 'licence_status', in: 'query', description: 'Keep datasets whose publisher terms have this status.', schema: { type: 'string', enum: ['open_licence', 'reuse_with_attribution', 'all_rights_reserved', 'no_licence_stated'] } },
      { name: 'updated_since', in: 'query', description: 'Keep datasets refreshed on or after this day (YYYY-MM-DD).', schema: { type: 'string', format: 'date' } },
      { name: 'fields', in: 'query', description: 'Comma-separated dataset fields to return. Each dataset then carries only those members, whatever the Dataset shape lists as required.', schema: { type: 'string' }, example: 'id,title,licence' },
      { name: 'sort', in: 'query', description: 'Sort by `id`, `title` or `refreshed_at`. A leading `-` sorts descending.', schema: { type: 'string', default: 'id' } },
      limitParam(DATASETS_DEFAULT_LIMIT, DATASETS_MAX_LIMIT),
      offsetParam(1_000_000),
    ],
    produces: { 'application/json': 'DatasetList' },
    handler: listDatasets,
  },
  {
    id: 'datasets.get',
    path: '/v1/datasets/{id}',
    summary: 'Describe one dataset',
    description: 'Fields with labels and units, sources, vintage, licence and a ready-made citation. Spatial datasets list their downloadable files under `distributions`.',
    parameters: [datasetId],
    produces: { 'application/json': 'DatasetDetail' },
    handler: getDataset,
  },
  {
    id: 'datasets.rows',
    path: '/v1/datasets/{id}/rows',
    summary: 'Read rows as JSON',
    description: 'Rows of an Indicator Table. Send `Accept: text/csv` or `?format=csv` for CSV instead.',
    parameters: [...rowParameters, { name: 'format', in: 'query', description: '`json` (default) or `csv`.', schema: { type: 'string', enum: ['json', 'csv'] } }],
    produces: { 'application/json': 'RowList', 'text/csv': null },
    handler: getRows,
  },
  {
    id: 'datasets.rows_csv',
    path: '/v1/datasets/{id}/rows.csv',
    summary: 'Read rows as CSV',
    description: 'The same rows as CSV (RFC 4180, header of field ids, no comment lines). Paging, licence and version travel in the `Link`, `X-Total-Count`, `X-Licence-Status` and `X-Dataset-Version` headers.',
    parameters: rowParameters,
    produces: { 'text/csv': null },
    handler: getRowsCsv,
  },
  {
    id: 'datasets.aggregate',
    path: '/v1/datasets/{id}/aggregate',
    summary: 'Group and total rows',
    description:
      'Grouped counts, sums, means, minimums and maximums of an Indicator Table. Output columns are the `group_by` fields, then `count`, then `<function>_<field>` (for example `sum_population`). Filters use the rows grammar. A field can be summed only if the table declares it summable; rates and shares cannot.',
    parameters: [
      datasetId,
      { name: 'group_by', in: 'query', description: 'Comma-separated dimension fields to group by (at most 4). Omit for one total row.', schema: { type: 'string' }, example: 'year' },
      { name: 'count', in: 'query', description: '`true` to count the rows in each group.', schema: { type: 'string', enum: ['true'] }, example: 'true' },
      { name: 'sum', in: 'query', description: 'Comma-separated numeric fields to add up.', schema: { type: 'string' } },
      { name: 'mean', in: 'query', description: 'Comma-separated numeric fields to average.', schema: { type: 'string' } },
      { name: 'min', in: 'query', description: 'Comma-separated numeric fields: smallest value.', schema: { type: 'string' } },
      { name: 'max', in: 'query', description: 'Comma-separated numeric fields: largest value.', schema: { type: 'string' } },
      { name: '{field}', in: 'query', description: 'Filter rows before grouping, as on the rows endpoint.', schema: { type: 'string' } },
      { name: 'sort', in: 'query', description: 'Sort by output column. A leading `-` sorts descending.', schema: { type: 'string' } },
      limitParam(1000, AGGREGATE_MAX_ROWS),
    ],
    produces: { 'application/json': 'RowList' },
    handler: getAggregate,
  },
  {
    id: 'datasets.features',
    path: '/v1/datasets/{id}/features',
    summary: 'Read map features',
    description:
      'GeoJSON features of a spatial dataset: points, lines or areas with their properties. Filter by bounding box, by distance from a point (nearest first, with `distance_km` added), or by property value. Lines and areas are placed by the centre of their bounding box when measuring distance.',
    parameters: [
      { ...datasetId, example: 'metro' },
      { name: 'bbox', in: 'query', description: 'Keep features touching this box: west,south,east,north in degrees.', schema: { type: 'string' }, example: '79.8,6.8,80.0,7.0' },
      { name: 'near', in: 'query', description: 'Sort by distance from this point: longitude,latitude.', schema: { type: 'string' } },
      { name: 'radius_km', in: 'query', description: 'With `near`, keep features within this many kilometres.', schema: { type: 'number', exclusiveMinimum: 0 } },
      { name: 'layer', in: 'query', description: 'Which layer, when the dataset has several (`layers` on the dataset). Default: the first.', schema: { type: 'string' } },
      { name: '{property}', in: 'query', description: 'Keep features whose property equals this value.', schema: { type: 'string' } },
      { name: 'fields', in: 'query', description: 'Comma-separated properties to return.', schema: { type: 'string' } },
      { name: 'geometry', in: 'query', description: '`false` to leave the shapes out and return properties only.', schema: { type: 'string', enum: ['true', 'false'], default: 'true' } },
      limitParam(FEATURES_DEFAULT_LIMIT, FEATURES_MAX_LIMIT),
      offsetParam(1_000_000),
    ],
    produces: { 'application/geo+json': 'FeatureCollection' },
    handler: getFeatures,
  },
  {
    id: 'changes.list',
    path: '/v1/changes',
    summary: 'See which datasets changed',
    description:
      'Datasets whose content was refreshed on or after a day, newest first. Each has a `version` that changes exactly when the data does, so you can refetch only what moved. The same list is an Atom feed at `/v1/changes.atom`, which needs no key.',
    parameters: [
      { name: 'since', in: 'query', description: 'Earliest refresh day to include (YYYY-MM-DD).', schema: { type: 'string', format: 'date' }, example: '2026-11-01' },
      limitParam(100, 500),
      offsetParam(1_000_000),
    ],
    produces: { 'application/json': 'ChangeList' },
    handler: listChanges,
  },
]

/** Headers a deprecated route adds to every response (RFC 9745 Deprecation, RFC 8594 Sunset). */
export function deprecationHeaders(route: Pick<Route, 'deprecated'>): Record<string, string> {
  if (!route.deprecated) return {}
  return {
    Deprecation: `@${Math.floor(Date.parse(route.deprecated.since) / 1000)}`,
    Sunset: new Date(route.deprecated.sunset).toUTCString(),
    ...(route.deprecated.successor ? { Link: `<${route.deprecated.successor}>; rel="successor-version"` } : {}),
  }
}

export interface RouteMatch {
  route: Route
  params: Record<string, string>
}

const COMPILED = ROUTES.map((route) => ({
  route,
  names: [...route.path.matchAll(/\{(\w+)\}/g)].map((match) => match[1]!),
  pattern: new RegExp(`^${route.path.replace(/[.]/g, '\\.').replace(/\{\w+\}/g, '([^/]+?)')}$`),
}))

export function matchRoute(path: string): RouteMatch | null {
  const trimmed = path.length > 1 ? path.replace(/\/+$/, '') : path
  // `/rows.csv` must win over `{id}` swallowing a dotted id; ids never contain dots.
  for (const { route, names, pattern } of [...COMPILED].sort((a, b) => b.route.path.length - a.route.path.length)) {
    const match = pattern.exec(trimmed)
    if (!match) continue
    const params: Record<string, string> = {}
    try {
      names.forEach((name, index) => {
        params[name] = decodeURIComponent(match[index + 1]!)
      })
    } catch {
      return null
    }
    if (Object.values(params).some((value) => value.includes('.'))) continue
    return { route, params }
  }
  return null
}

const ref = (name: string): JsonObject => ({ $ref: `#/components/schemas/${name}` })
const nullable = (schema: JsonObject): JsonObject => ({ anyOf: [schema, { type: 'null' }] })
const str: JsonObject = { type: 'string' }
const nullableString = nullable(str)

const SCHEMAS: JsonObject = {
  Index: {
    type: 'object',
    required: ['data', 'links'],
    properties: { data: { type: 'object', required: ['name', 'version'], properties: { name: str, version: str } }, links: { type: 'object', additionalProperties: str } },
  },
  Licence: {
    type: 'object',
    description: "What the dataset's publisher states about reuse, read on the publisher's own site.",
    required: ['status', 'label', 'licence', 'statement', 'terms_url', 'attribution', 'checked_on'],
    properties: {
      status: { type: 'string', enum: ['open_licence', 'reuse_with_attribution', 'all_rights_reserved', 'no_licence_stated'] },
      label: str,
      licence: nullable({ type: 'object', required: ['id', 'name', 'url'], properties: { id: str, name: str, url: str } }),
      statement: str,
      terms_url: str,
      attribution: str,
      checked_on: { type: 'string', format: 'date' },
    },
  },
  Publisher: { type: 'object', required: ['id', 'name', 'type'], properties: { id: nullableString, name: str, type: nullableString } },
  Dataset: {
    type: 'object',
    required: ['id', 'kind', 'title', 'description', 'publisher', 'licence', 'vintage', 'refreshed_at', 'version', 'freshness', 'links'],
    properties: {
      id: str,
      kind: { type: 'string', enum: ['table', 'spatial'] },
      title: str,
      description: str,
      publisher: ref('Publisher'),
      licence: nullable(ref('Licence')),
      vintage: { type: 'string', description: 'The period the source covers, in the publisher’s words.' },
      refreshed_at: nullableString,
      freshness: { type: 'string', enum: ['fresh', 'due', 'overdue', 'live', 'invalid'] },
      version: { ...nullableString, description: 'Changes exactly when the data does.' },
      links: { type: 'object', required: ['self', 'web'], properties: { self: str, rows: str, csv: str, aggregate: str, features: str, web: str } },
    },
  },
  Field: {
    type: 'object',
    required: ['id', 'label', 'role', 'type', 'unit'],
    properties: {
      id: str,
      label: str,
      role: { type: 'string', enum: ['dimension', 'measure'] },
      type: { type: 'string', enum: ['string', 'number', 'integer', 'year', 'period', 'boolean'] },
      unit: nullableString,
    },
  },
  Source: {
    type: 'object',
    required: ['id', 'name', 'publisher', 'url', 'licence', 'licence_status', 'vintage'],
    properties: { id: str, name: str, publisher: str, url: str, licence: str, licence_status: str, vintage: str, refreshed_at: nullableString },
  },
  Distribution: {
    type: 'object',
    required: ['entity_id', 'title', 'format', 'media_type', 'url', 'geometry'],
    properties: { entity_id: str, title: str, format: { type: 'string', enum: ['geojson', 'pmtiles'] }, media_type: str, url: str, geometry: str },
  },
  Page: {
    type: 'object',
    required: ['total', 'returned', 'limit', 'offset'],
    properties: { total: { type: 'integer' }, returned: { type: 'integer' }, limit: { type: 'integer' }, offset: { type: 'integer' } },
  },
  PageLinks: {
    type: 'object',
    required: ['self', 'first', 'prev', 'next'],
    properties: { self: str, first: str, prev: nullableString, next: nullableString },
  },
  DatasetList: {
    type: 'object',
    required: ['data', 'meta', 'links'],
    properties: { data: { type: 'array', items: ref('Dataset') }, meta: ref('Page'), links: ref('PageLinks') },
  },
  DatasetDetail: {
    type: 'object',
    required: ['data', 'links'],
    properties: {
      data: {
        allOf: [
          ref('Dataset'),
          {
            type: 'object',
            required: ['sources'],
            properties: {
              sources: { type: 'array', items: ref('Source') },
              row_count: nullable({ type: 'integer' }),
              fields: nullable({ type: 'array', items: ref('Field') }),
              requires: nullableString,
              version: nullableString,
              citation: str,
              distributions: { type: 'array', items: ref('Distribution') },
              layers: { type: 'array', description: 'Layers the features endpoint can read.', items: { type: 'object', required: ['id', 'title', 'geometry'], properties: { id: str, title: str, geometry: str } } },
            },
          },
        ],
      },
      links: { type: 'object', required: ['self', 'collection'], additionalProperties: str },
    },
  },
  RowList: {
    type: 'object',
    required: ['data', 'meta', 'links'],
    properties: {
      data: { type: 'array', items: { type: 'object', description: 'One row: field id to value. Missing values are null.', additionalProperties: { type: ['string', 'number', 'boolean', 'null'] } } },
      meta: {
        allOf: [
          ref('Page'),
          {
            type: 'object',
            required: ['dataset_id', 'fields', 'version', 'vintage', 'publisher', 'licence'],
            properties: {
              dataset_id: str,
              fields: { type: 'array', items: ref('Field') },
              version: nullableString,
              vintage: str,
              publisher: str,
              licence: nullable({ type: 'object', required: ['status', 'label', 'name', 'url', 'attribution'], properties: { status: str, label: str, name: nullableString, url: str, attribution: str } }),
            },
          },
        ],
      },
      links: { type: 'object', required: ['self', 'dataset'], properties: { self: str, first: str, prev: nullableString, next: nullableString, dataset: str, csv: str, rows: str } },
    },
  },
  FeatureCollection: {
    type: 'object',
    description: 'A GeoJSON FeatureCollection (RFC 7946) with `meta` and `links` added.',
    required: ['type', 'features', 'meta', 'links'],
    properties: {
      type: { type: 'string', enum: ['FeatureCollection'] },
      features: {
        type: 'array',
        items: {
          type: 'object',
          required: ['type', 'properties', 'geometry'],
          properties: { type: { type: 'string', enum: ['Feature'] }, properties: { type: 'object', additionalProperties: true }, geometry: nullable({ type: 'object', required: ['type', 'coordinates'], properties: { type: str } }) },
        },
      },
      meta: { allOf: [ref('Page'), { type: 'object', required: ['dataset_id', 'layer', 'version', 'vintage', 'publisher', 'licence'], properties: { dataset_id: str, layer: str, version: nullableString, vintage: str, publisher: str } }] },
      links: { allOf: [ref('PageLinks'), { type: 'object', required: ['dataset'], properties: { dataset: str } }] },
    },
  },
  ChangeList: {
    type: 'object',
    required: ['data', 'meta', 'links'],
    properties: {
      data: {
        type: 'array',
        items: {
          type: 'object',
          required: ['id', 'kind', 'title', 'version', 'refreshed_at', 'links'],
          properties: { id: str, kind: str, title: str, version: str, refreshed_at: str, links: { type: 'object', required: ['dataset'], properties: { dataset: str } } },
        },
      },
      meta: ref('Page'),
      links: ref('PageLinks'),
    },
  },
  Problem: {
    type: 'object',
    description: 'RFC 9457 problem details. `code` is stable; switch on it, not on `title`.',
    required: ['type', 'title', 'status', 'detail', 'instance', 'code', 'request_id'],
    properties: { type: str, title: str, status: { type: 'integer' }, detail: str, instance: str, code: { type: 'string', enum: Object.keys(PROBLEMS) }, request_id: str },
    additionalProperties: true,
  },
}

const problemResponse = (description: string): JsonObject => ({ description, content: { 'application/problem+json': { schema: ref('Problem') } } })

const RESPONSE_HEADERS: JsonObject = {
  ETag: { description: 'Validator of this exact body. Send it back as `If-None-Match` to get `304`. A dataset description carries today’s date in its citation, so its ETag changes daily.', schema: str },
  'RateLimit-Policy': { description: 'The limit that applies to this key, for example `"per-key";q=120;w=60`.', schema: str },
  'X-RateLimit-Limit': { description: 'Calls allowed per minute for this key.', schema: { type: 'integer' } },
  'X-Request-Id': { description: 'Quote this when reporting a problem.', schema: str },
  Link: { description: 'RFC 8288 links: `next`, `prev`, `describedby`, `license` or `terms-of-service`.', schema: str },
}

/** OpenAPI 3.1 description of the routes above, for the origin the caller used. */
export function openApiDocument(origin: string): JsonObject {
  const paths: JsonObject = {}
  for (const route of ROUTES) {
    const content: JsonObject = {}
    for (const [media, schema] of Object.entries(route.produces)) content[media] = schema ? { schema: ref(schema) } : { schema: str }
    const responses: JsonObject = {
      '200': { description: 'OK', headers: RESPONSE_HEADERS, content },
      '304': { description: 'Not modified: the `If-None-Match` validator still matches.' },
      '400': problemResponse('A parameter is unknown or not valid.'),
    }
    if (!route.public) {
      responses['401'] = problemResponse('The key is missing, malformed, revoked or expired.')
      responses['403'] = problemResponse('The key or its organisation is suspended, the key may not be used from this website, or the dataset is not available to this key.')
      responses['429'] = {
        ...problemResponse('The per-minute limit (`rate_limited`) or the monthly quota (`quota_exceeded`) was reached. Wait for `Retry-After` seconds.'),
        headers: { 'Retry-After': { description: 'Seconds to wait.', schema: { type: 'integer' } } },
      }
    }
    if (route.path.includes('{')) responses['404'] = problemResponse('No such dataset, or the dataset has no rows.')
    if (route.id.startsWith('datasets.rows')) {
      responses['406'] = problemResponse('`format` is neither `json` nor `csv`.')
      responses['413'] = problemResponse('More rows match than can be paged through. Add a filter.')
    }
    responses.default = problemResponse('Any other failure, including `405` for a method other than GET and `500` / `503` on our side.')
    paths[route.path] = {
      get: {
        operationId: route.id.replace(/[._](\w)/g, (_, letter: string) => letter.toUpperCase()),
        summary: route.summary,
        description: route.description,
        ...(route.public ? { security: [] } : {}),
        ...(route.deprecated ? { deprecated: true } : {}),
        parameters: route.parameters.map((parameter) => ({
          name: parameter.name,
          in: parameter.in,
          required: parameter.required ?? false,
          description: parameter.description,
          schema: parameter.schema,
          ...(parameter.example !== undefined ? { example: parameter.example } : {}),
        })),
        responses,
      },
    }
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'developing-country.org data API',
      version: API_VERSION,
      summary: 'Official public statistics as JSON and CSV.',
      description: [
        'Read every Indicator Table on developing-country.org, with its source, vintage and licence.',
        '',
        `**Keys.** The API is free. Register your organisation at ${PORTAL_URL} and create a key per environment. Send the whole key as \`Authorization: Bearer dc_live_…\` or \`X-API-Key\`. The part before the last underscore is your client id and the part after it is your token, so \`curl -u CLIENT_ID:TOKEN\` also works.`,
        '',
        `**Limits.** ${RATE_LIMITS.production.limit} calls a minute for a production key and ${RATE_LIMITS.development.limit} for a development key, and ${DEFAULT_MONTHLY_QUOTA.toLocaleString('en-GB')} calls a month per organisation. Over either you get \`429\` with \`Retry-After\`.`,
        '',
        '**Changes.** Anything a client could notice is listed at `/v1/changelog`. A breaking change gets a new version path; a route is marked deprecated (with `Deprecation` and `Sunset` headers) at least six months before it is removed.',
        '',
        '**Browsers.** A key is server-side unless you list the websites that may use it. Calls from any other web page are refused with `403`.',
        '',
        '**Licences.** Being able to read a dataset does not by itself give permission to republish it. Read `licence` on each dataset.',
      ].join('\n'),
      license: { name: 'Apache-2.0 (the API software); each dataset carries its own licence', identifier: 'Apache-2.0' },
    },
    servers: [{ url: origin }],
    security: [{ bearerKey: [] }, { headerKey: [] }, { clientIdAndToken: [] }],
    paths,
    components: {
      securitySchemes: {
        bearerKey: { type: 'http', scheme: 'bearer', description: 'The whole key, for example `dc_live_k3m9x2p7q4wz_…`.' },
        headerKey: { type: 'apiKey', in: 'header', name: 'X-API-Key', description: 'The whole key.' },
        clientIdAndToken: { type: 'http', scheme: 'basic', description: 'Client id as the user name, token as the password.' },
      },
      schemas: SCHEMAS,
    },
  }
}
