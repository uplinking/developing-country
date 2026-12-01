// The whole API as one Markdown document, written for an AI coding agent to
// read in a single pass: how to authenticate, every endpoint and parameter,
// the response shapes, the error codes and the full list of datasets.
//
// It is built from the same route table and catalogue the API serves from, so
// it cannot drift from the real behaviour. Served at /v1/llms.txt and
// /v1/docs.md, and copied by the "Copy for your AI agent" button in the portal.

import type { JsonObject } from '@developing-country/domain/json'
import { DEFAULT_MONTHLY_QUOTA, RATE_LIMITS } from '../developer/limits'
import { ROWS_DEFAULT_LIMIT, ROWS_MAX_LIMIT, catalogue } from './datasets'
import { PROBLEMS } from './problem'
import { PORTAL_URL, ROUTES, openApiDocument } from './routes'

export const AGENT_GUIDE_PATHS = ['/v1/llms.txt', '/v1/docs.md']

interface SchemaNode {
  $ref?: string
  type?: string | string[]
  enum?: string[]
  description?: string
  properties?: Record<string, SchemaNode>
  required?: string[]
  items?: SchemaNode
  allOf?: SchemaNode[]
  anyOf?: SchemaNode[]
}

const refName = (schema: SchemaNode): string | undefined => schema.$ref?.split('/').at(-1)

function typeText(schema: SchemaNode): string {
  const name = refName(schema)
  if (name) return name
  if (schema.anyOf) return schema.anyOf.map(typeText).join(' or ')
  if (schema.allOf) return schema.allOf.map(typeText).join(' + ')
  if (schema.type === 'array' && schema.items) return `list of ${typeText(schema.items)}`
  if (schema.enum) return schema.enum.map((value) => `"${value}"`).join(' | ')
  return Array.isArray(schema.type) ? schema.type.join(' | ') : schema.type ?? 'object'
}

function members(schema: SchemaNode, all: Record<string, SchemaNode>): Array<[string, SchemaNode, boolean]> {
  const resolved = refName(schema) ? all[refName(schema)!]! : schema
  const own = Object.entries(resolved.properties ?? {}).map(([name, sub]): [string, SchemaNode, boolean] => [name, sub, resolved.required?.includes(name) ?? false])
  return [...(resolved.allOf ?? []).flatMap((part) => members(part, all)), ...own]
}

/** Markdown table cells cannot hold a pipe or a newline. */
const cell = (text: string): string => text.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()

export function agentGuide(apiOrigin: string): string {
  const base = `${apiOrigin}/v1`
  const document = openApiDocument(apiOrigin)
  const schemas = (document.components as JsonObject).schemas as unknown as Record<string, SchemaNode>
  const datasets = [...catalogue().values()]
  const tables = datasets.filter((dataset) => dataset.kind === 'table')
  const lines: string[] = []
  const add = (...text: string[]) => void lines.push(...text)

  add(
    '# developing-country.org data API: guide for AI coding agents',
    '',
    'You are helping someone build an app on official public statistics from developing-country.org (Sri Lanka today, more countries later). This page is everything you need: authentication, every endpoint, the response shapes, the error codes and the list of datasets. It is generated from the running API, so trust it over anything you remember.',
    '',
    `- Base URL: \`${base}\``,
    `- Machine-readable contract (OpenAPI 3.1): ${base}/openapi.json`,
    `- Keys, free: ${PORTAL_URL}`,
    '- Read-only. Every request is a `GET`. Responses are JSON unless you ask for CSV.',
    '',
    '## How to work',
    '',
    '1. Ask the person for their API key if you do not have one, and read it from an environment variable named `DC_API_KEY`. Never hard-code it, never commit it, never print it.',
    '2. Call the API from server code. A key works from a browser only if its owner has listed that website on the key; otherwise the API answers `403 origin_not_allowed`. If the app has no backend, tell the person to add their site under the key’s "Allowed websites" in the portal.',
    `3. Find datasets in the list at the end of this page, or with \`GET ${base}/datasets?q=…\`.`,
    `4. Before filtering a dataset, call \`GET ${base}/datasets/{id}\` and read \`fields\`. Field ids differ between datasets; do not guess them.`,
    '5. Page with `links.next` until it is `null`. Do not compute offsets yourself.',
    '6. Show the publisher and licence from `meta` wherever you show the data. Reading a dataset is not permission to republish it: check `licence.status`.',
    '7. On an error, branch on the `code` field. Do not parse `title` or `detail`.',
    '8. For totals and averages use `/aggregate` instead of downloading rows and adding them up. For maps use `/features` with a `bbox`.',
    `9. To keep a copy fresh, remember each dataset’s \`version\` and poll \`GET ${base}/changes?since=YYYY-MM-DD\` (or the keyless feed ${base}/changes.atom). Refetch only datasets whose \`version\` changed.`,
    '',
    '## Authentication',
    '',
    'Send the whole key in a header. Any one of these works:',
    '',
    '```http',
    'Authorization: Bearer dc_live_k3m9x2p7q4wz_…',
    'X-API-Key: dc_live_k3m9x2p7q4wz_…',
    '```',
    '',
    'A key is a client id and a token in one string: everything before the last underscore is the client id, the rest is the token. `curl -u CLIENT_ID:TOKEN` (HTTP Basic) also works. Keys starting `dc_dev_` are for development, `dc_live_` for production.',
    '',
    `Limits: ${RATE_LIMITS.production.limit} calls a minute for a \`dc_live_\` key, ${RATE_LIMITS.development.limit} for a \`dc_dev_\` key. Over the limit the API answers \`429 rate_limited\` with a \`Retry-After\` header in seconds; wait that long and retry. Each organisation also has a monthly quota of ${DEFAULT_MONTHLY_QUOTA.toLocaleString('en-GB')} calls (\`X-Quota-Limit\` and \`X-Quota-Used\` on every response); past it the answer is \`429 quota_exceeded\` until the first of next month, so do not retry in a loop. Cache what you can: every \`200\` carries an \`ETag\`, and sending it back as \`If-None-Match\` returns \`304\` with no body.`,
    '',
    '## Response envelope',
    '',
    'Every list has the same shape:',
    '',
    '```json',
    '{',
    '  "data": [ { "…": "one item per entry" } ],',
    '  "meta": { "total": 131, "returned": 100, "limit": 100, "offset": 0 },',
    `  "links": { "self": "…", "first": "…", "prev": null, "next": "${base}/datasets?limit=100&offset=100" }`,
    '}',
    '```',
    '',
    'A single resource is `{ "data": { … }, "links": { … } }`. Missing values in rows are `null`.',
    '',
    '## Endpoints',
    '',
  )

  for (const route of ROUTES) {
    const example = route.path.replace('{id}', 'ccpi-monthly')
    add(`### GET ${route.path}`, '', `${route.summary}. ${route.description}${route.public ? ' No key needed.' : ''}`, '')
    if (route.parameters.length) {
      add('| Parameter | In | Meaning |', '| --- | --- | --- |')
      for (const parameter of route.parameters) {
        add(`| \`${parameter.name}\`${parameter.required ? ' (required)' : ''} | ${parameter.in} | ${cell(parameter.description)} |`)
      }
      add('')
    }
    add('```bash', `curl${route.public ? '' : ' -H "Authorization: Bearer $DC_API_KEY"'} "${apiOrigin}${example}"`, '```', '')
  }

  add(
    '## Filtering, sorting and paging rows',
    '',
    'On `/v1/datasets/{id}/rows` any field of the dataset is a filter:',
    '',
    '| Query | Keeps rows where |',
    '| --- | --- |',
    '| `?district=Colombo` | the field equals the value |',
    '| `?district=Colombo,Gampaha` | the field is any of the values |',
    '| `?year.gte=2020&year.lte=2024` | the field is in the range, both ends included |',
    '| `?fields=year,district,value` | (returns only these columns, in this order) |',
    '| `?sort=-year,district` | (sorts; a leading `-` is descending) |',
    '',
    `At most 8 filters per request. \`limit\` defaults to ${ROWS_DEFAULT_LIMIT} and may be up to ${ROWS_MAX_LIMIT}. An unknown parameter is a \`400\` whose body lists \`valid_fields\`. Range filters work on numbers, years and periods, not on text. Values are case-sensitive.`,
    '',
    'For CSV add `.csv` to the rows path or send `Accept: text/csv`. The CSV has a header row of field ids and no comment lines; the total, licence and version are in the `X-Total-Count`, `X-Licence-Status` and `X-Dataset-Version` headers, and the next page is in the `Link` header.',
    '',
    '## Totals and maps',
    '',
    '```bash',
    '# One row per year: how many rows, and the mean of a measure',
    `curl -H "Authorization: Bearer $DC_API_KEY" "${base}/datasets/ccpi-monthly/aggregate?count=true&mean=headline_index&period.gte=2024-01"`,
    '',
    '# Map features inside a box (west,south,east,north), as GeoJSON',
    `curl -H "Authorization: Bearer $DC_API_KEY" "${base}/datasets/metro/features?bbox=79.8,6.85,79.95,7.0"`,
    '',
    '# The 10 features nearest a point, properties only',
    `curl -H "Authorization: Bearer $DC_API_KEY" "${base}/datasets/metro/features?near=79.85,6.93&limit=10&geometry=false"`,
    '```',
    '',
    'Aggregate output columns are the `group_by` fields, then `count`, then `<function>_<field>` such as `sum_population`. A field can be summed only if the dataset declares it summable; rates, shares and indexes cannot, and asking returns `400 invalid_query` explaining why. Features come back as a GeoJSON `FeatureCollection` with `meta` and `links` added; datasets that list `layers` on their description support it.',
    '',
    '## A complete example',
    '',
    '```js',
    '// Node 18+, no dependencies. Reads every row of a filtered table.',
    `const BASE = "${base}";`,
    'const headers = { Authorization: `Bearer ${process.env.DC_API_KEY}` };',
    '',
    'async function rows(datasetId, query = "") {',
    '  const out = [];',
    '  let url = `${BASE}/datasets/${datasetId}/rows?${query}`;',
    '  while (url) {',
    '    const res = await fetch(url, { headers });',
    '    if (res.status === 429) {',
    '      await new Promise((r) => setTimeout(r, Number(res.headers.get("Retry-After") ?? 60) * 1000));',
    '      continue;',
    '    }',
    '    const body = await res.json();',
    '    if (!res.ok) throw new Error(`${body.code}: ${body.detail}`);',
    '    out.push(...body.data);',
    '    url = body.links.next;',
    '  }',
    '  return out;',
    '}',
    '',
    'const cpi = await rows("ccpi-monthly", "period.gte=2025-01&sort=period&fields=period,headline_index");',
    '```',
    '',
    '```python',
    'import os, time, requests',
    '',
    `BASE = "${base}"`,
    'HEADERS = {"Authorization": f"Bearer {os.environ[\'DC_API_KEY\']}"}',
    '',
    'def rows(dataset_id, **params):',
    '    out, url = [], f"{BASE}/datasets/{dataset_id}/rows"',
    '    while url:',
    '        res = requests.get(url, headers=HEADERS, params=params)',
    '        if res.status_code == 429:',
    '            time.sleep(int(res.headers.get("Retry-After", 60)))',
    '            continue',
    '        body = res.json()',
    '        if not res.ok:',
    '            raise RuntimeError(f"{body[\'code\']}: {body[\'detail\']}")',
    '        out += body["data"]',
    '        url, params = body["links"]["next"], None  # the next link already carries the query',
    '    return out',
    '```',
    '',
    '## Errors',
    '',
    'Every error is an RFC 9457 problem document with content type `application/problem+json`:',
    '',
    '```json',
    '{ "type": "…#problem-rate_limited", "title": "Too many requests", "status": 429, "detail": "…", "instance": "/v1/datasets", "code": "rate_limited", "request_id": "…" }',
    '```',
    '',
    '| `code` | Status | Meaning |',
    '| --- | --- | --- |',
  )
  for (const [code, problem] of Object.entries(PROBLEMS)) add(`| \`${code}\` | ${problem.status} | ${problem.title} |`)

  add('', '## Response shapes', '')
  for (const [name, schema] of Object.entries(schemas)) {
    const rows = members(schema, schemas)
    if (rows.length === 0) continue
    add(`### ${name}`, '')
    if (schema.description) add(schema.description, '')
    add('| Member | Type | Notes |', '| --- | --- | --- |')
    for (const [member, sub, required] of rows) {
      add(`| \`${member}\` | ${cell(typeText(sub))} | ${cell(`${required ? '' : 'Optional. '}${sub.description ?? ''}`)} |`)
      // Members a shape adds inline (not through a named shape) are listed under it, dotted.
      const inline = [sub, ...(sub.allOf ?? [])].filter((part) => !refName(part) && part.properties)
      for (const part of inline) {
        for (const [name, nested] of Object.entries(part.properties!)) {
          add(`| \`${member}.${name}\` | ${cell(typeText(nested))} | ${cell(`${part.required?.includes(name) ? '' : 'Optional. '}${nested.description ?? ''}`)} |`)
        }
      }
    }
    add('')
  }

  add(
    '## Licences',
    '',
    'Each dataset carries `licence`, recorded from its publisher’s own website. `licence.status` is one of:',
    '',
    '- `open_licence`: an open licence is named in `licence.licence`.',
    '- `reuse_with_attribution`: reproduction is allowed with credit; read `licence.statement` for limits.',
    '- `all_rights_reserved`: the publisher grants no general permission to redistribute.',
    '- `no_licence_stated`: no reuse terms were found.',
    '',
    'Many government publishers name no open licence. Showing figures with a citation is different from republishing a whole table; tell the person when a dataset they want to redistribute is not openly licensed. Credit the publisher as `licence.attribution` says, and use the ready-made `citation` on the dataset.',
    '',
    `## Datasets (${datasets.length})`,
    '',
    `These are the dataset ids, for \`/v1/datasets/{id}\`. ${tables.length} are tables with a rows endpoint; the rest are spatial and list downloadable GeoJSON or PMTiles files under \`distributions\`.`,
    '',
    '| id | Kind | Title |',
    '| --- | --- | --- |',
  )
  for (const dataset of datasets) add(`| \`${dataset.id}\` | ${dataset.kind} | ${cell(dataset.entry.title)} |`)
  add('')
  return lines.join('\n')
}
