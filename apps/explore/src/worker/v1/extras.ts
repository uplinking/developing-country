// /v1 beyond plain rows: grouped totals, spatial features, and what changed.

import type { JsonObject, JsonValue } from '@developing-country/domain/json'
import type { AssetFeature } from '../assets'
import { bboxesIntersect, geometryBbox, type Bbox } from '../../shared/bboxGeometry'
import { selectArgs } from '../tableExport'
import {
  catalogue,
  datasetOr404,
  fieldSchema,
  integerParam,
  json,
  licenceOf,
  linkHeader,
  listParam,
  pageLinks,
  publisherOf,
  rejectUnknown,
  staticVersion,
  type CoreResponse,
  type HandlerContext,
} from './datasets'
import { Problem, problemFromError } from './problem'

const AGGREGATE_FNS = ['sum', 'mean', 'min', 'max'] as const
const AGGREGATE_RESERVED = new Set(['group_by', 'count', 'sort', 'limit', ...AGGREGATE_FNS])
export const AGGREGATE_MAX_ROWS = 5000

/**
 * GET /v1/datasets/{id}/aggregate?group_by=district&sum=population&mean=density
 * Filters use the rows grammar. Output columns are the group_by fields, then
 * `count` if asked, then `<fn>_<field>` for each aggregate.
 */
export async function getAggregate(ctx: HandlerContext): Promise<CoreResponse> {
  const dataset = datasetOr404(ctx.params.id!)
  if (dataset.kind !== 'table') throw new Problem('not_a_table', `\`${dataset.id}\` is a spatial dataset; it has no rows to aggregate.`, { dataset_id: dataset.id })
  const params = ctx.url.searchParams
  const limit = integerParam(params, 'limit', 1000, 1, AGGREGATE_MAX_ROWS)
  const aggregates: JsonObject[] = []
  const count = params.get('count')
  if (count !== null && count !== '' && count !== 'true' && count !== '1') {
    throw new Problem('invalid_parameter', 'Use `count=true` to count rows in each group.', { parameter: 'count' })
  }
  if (count !== null) aggregates.push({ fn: 'count', as: 'count' })
  for (const fn of AGGREGATE_FNS) for (const field of listParam(params, fn) ?? []) aggregates.push({ fn, field, as: `${fn}_${field}` })
  if (aggregates.length === 0) {
    throw new Problem('invalid_parameter', 'Ask for at least one of `count=true`, `sum=`, `mean=`, `min=` or `max=`.', { parameter: 'sum', valid_parameters: ['count', ...AGGREGATE_FNS] })
  }

  try {
    // The field list types the filters; then the shared select grammar builds `where`.
    const fields = (await ctx.tables.read(dataset.id, new URLSearchParams())).result.field_schema
    const filters = new URLSearchParams()
    for (const [key, value] of params) if (!AGGREGATE_RESERVED.has(key)) filters.append(key, value)
    const where = selectArgs(dataset.id, filters, fields).where
    const sort = listParam(params, 'sort')
    const result = await ctx.tables.aggregate({
      op: 'select',
      dataset_id: dataset.id,
      group_by: listParam(params, 'group_by') ?? [],
      aggregates,
      limit,
      ...(where ? { where } : {}),
      ...(sort ? { order_by: sort.map((part) => (part.startsWith('-') ? { field: part.slice(1), direction: 'desc' } : { field: part, direction: 'asc' })) } : {}),
    })
    const licence = licenceOf(dataset.id)
    const self = `${ctx.origin}/v1/datasets/${encodeURIComponent(dataset.id)}`
    return json(
      {
        data: result.rows,
        meta: {
          dataset_id: dataset.id,
          total: result.total_count,
          returned: result.rows.length,
          limit,
          offset: 0,
          fields: fieldSchema(result.field_schema),
          version: result.dataset_versions?.[0]?.versionId ?? staticVersion(dataset.id)?.version ?? null,
          vintage: dataset.entry.vintage,
          publisher: String(publisherOf(dataset).name),
          licence: licence ? { status: licence.status, label: licence.label, name: licence.licence?.name ?? null, url: licence.licence?.url ?? licence.terms_url, attribution: licence.attribution } : null,
        },
        links: { self: ctx.url.toString(), dataset: self, rows: `${self}/rows` },
      },
      { headers: { Link: linkHeader([[self, 'describedby'], [licence?.licence?.url, 'license']]), 'X-Total-Count': String(result.total_count) }, dataset: dataset.id },
    )
  } catch (error) {
    const problem = problemFromError(error)
    if (problem.code === 'unknown_parameter') throw new Problem('unknown_parameter', problem.detail, { ...problem.extras, reserved: [...AGGREGATE_RESERVED] })
    throw problem
  }
}

export const FEATURES_DEFAULT_LIMIT = 100
export const FEATURES_MAX_LIMIT = 1000
const FEATURE_RESERVED = new Set(['bbox', 'near', 'radius_km', 'layer', 'fields', 'geometry', 'limit', 'offset'])

function numbers(raw: string, count: number, name: string, hint: string): number[] {
  const parts = raw.split(',').map((part) => Number(part.trim()))
  if (parts.length !== count || parts.some((part) => !Number.isFinite(part))) {
    throw new Problem('invalid_parameter', `\`${name}\` must be ${hint}.`, { parameter: name })
  }
  return parts
}

/** Great-circle distance in kilometres. */
function kilometres(a: [number, number], b: [number, number]): number {
  const rad = Math.PI / 180
  const dLat = (b[1] - a[1]) * rad
  const dLng = (b[0] - a[0]) * rad
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLng / 2) ** 2
  return 12742 * Math.asin(Math.sqrt(h))
}

/**
 * GET /v1/datasets/{id}/features?bbox=79.8,6.8,80.0,7.0
 * GeoJSON features of a spatial dataset, filtered by bounding box, by distance
 * from a point, or by property value. Lines and polygons are placed by the
 * centre of their bounding box when measuring distance.
 */
export async function getFeatures(ctx: HandlerContext): Promise<CoreResponse> {
  const dataset = datasetOr404(ctx.params.id!)
  if (dataset.layers.length === 0) {
    throw new Problem(
      'no_features',
      dataset.kind === 'table'
        ? `\`${dataset.id}\` is a table. Read it at /v1/datasets/${dataset.id}/rows.`
        : `\`${dataset.id}\` is published as map tiles only. Use the PMTiles link under \`distributions\`.`,
      { dataset_id: dataset.id },
    )
  }
  const params = ctx.url.searchParams
  const limit = integerParam(params, 'limit', FEATURES_DEFAULT_LIMIT, 1, FEATURES_MAX_LIMIT)
  const offset = integerParam(params, 'offset', 0, 0, 1_000_000)
  const layerId = params.get('layer')
  const layer = layerId ? dataset.layers.find((candidate) => candidate.id === layerId) : dataset.layers[0]
  if (!layer) throw new Problem('invalid_parameter', `\`${dataset.id}\` has no layer \`${layerId}\`.`, { parameter: 'layer', allowed: dataset.layers.map((candidate) => candidate.id) })
  const geometry = params.get('geometry')
  if (geometry !== null && geometry !== 'true' && geometry !== 'false') throw new Problem('invalid_parameter', '`geometry` must be `true` or `false`.', { parameter: 'geometry' })
  const bbox = params.has('bbox') ? (numbers(params.get('bbox')!, 4, 'bbox', 'west,south,east,north in degrees') as Bbox) : null
  const near = params.has('near') ? (numbers(params.get('near')!, 2, 'near', 'longitude,latitude in degrees') as [number, number]) : null
  const radius = params.has('radius_km') ? Number(params.get('radius_km')) : null
  if (radius !== null && (!near || !Number.isFinite(radius) || radius <= 0)) {
    throw new Problem('invalid_parameter', '`radius_km` must be a positive number and needs `near`.', { parameter: 'radius_km' })
  }
  const fields = listParam(params, 'fields')

  const collection = await ctx.spatial.collection(layer.path)
  if (!collection) throw new Problem('dataset_unavailable', 'The dataset could not be read just now. Try again shortly.')
  const filters = [...params].filter(([key]) => !FEATURE_RESERVED.has(key))
  if (filters.length) {
    const known = new Set(collection.features.slice(0, 200).flatMap((feature) => Object.keys(feature.properties ?? {})))
    const unknown = filters.find(([key]) => !known.has(key))
    if (unknown) {
      throw new Problem('unknown_parameter', `\`${unknown[0]}\` is neither a parameter of this endpoint nor a property of these features.`, { parameter: unknown[0], valid_properties: [...known].sort(), reserved: [...FEATURE_RESERVED] })
    }
  }

  let matched: Array<{ feature: AssetFeature; km: number | null }> = []
  for (const feature of collection.features) {
    if (!feature.geometry) continue
    if (filters.some(([key, value]) => String(feature.properties?.[key] ?? '') !== value)) continue
    const box = geometryBbox(feature.geometry.coordinates)
    if (bbox && !bboxesIntersect(box, bbox)) continue
    const km = near ? kilometres(near, [(box[0] + box[2]) / 2, (box[1] + box[3]) / 2]) : null
    if (radius !== null && km !== null && km > radius) continue
    matched.push({ feature, km })
  }
  if (near) matched = matched.sort((a, b) => (a.km ?? 0) - (b.km ?? 0))

  const total = matched.length
  const page = matched.slice(offset, offset + limit).map(({ feature, km }) => {
    const properties: JsonObject = fields ? Object.fromEntries(fields.map((field) => [field, feature.properties?.[field] ?? null])) : { ...feature.properties }
    if (km !== null) properties.distance_km = Math.round(km * 1000) / 1000
    return {
      type: 'Feature',
      ...(feature.id !== undefined ? { id: feature.id } : {}),
      properties,
      geometry: geometry === 'false' ? null : (feature.geometry as unknown as JsonValue),
    }
  })
  const licence = licenceOf(dataset.id)
  const self = `${ctx.origin}/v1/datasets/${encodeURIComponent(dataset.id)}`
  const links = pageLinks(ctx.url, { limit, offset, total })
  return {
    // A GeoJSON FeatureCollection; `meta` and `links` are foreign members, which RFC 7946 allows.
    body: JSON.stringify({
      type: 'FeatureCollection',
      features: page,
      meta: {
        dataset_id: dataset.id,
        layer: layer.id,
        total,
        returned: page.length,
        limit,
        offset,
        version: staticVersion(dataset.id)?.version ?? null,
        vintage: dataset.entry.vintage,
        publisher: String(publisherOf(dataset).name),
        licence: licence ? { status: licence.status, label: licence.label, name: licence.licence?.name ?? null, url: licence.licence?.url ?? licence.terms_url, attribution: licence.attribution } : null,
      },
      links: { ...links, dataset: self },
    }),
    contentType: 'application/geo+json; charset=utf-8',
    headers: { Link: linkHeader([[links.next as string | null, 'next'], [links.prev as string | null, 'prev'], [self, 'describedby'], [licence?.licence?.url, 'license']]), 'X-Total-Count': String(total) },
    dataset: dataset.id,
  }
}

interface Change {
  id: string
  kind: string
  title: string
  version: string
  refreshed_at: string
}

function changes(hidden: ReadonlySet<string>, since: string | null): Change[] {
  const out: Change[] = []
  for (const dataset of catalogue().values()) {
    const version = staticVersion(dataset.id)
    if (!version || hidden.has(dataset.id)) continue
    if (since && version.refreshedAt < since) continue
    out.push({ id: dataset.id, kind: dataset.kind, title: dataset.entry.title, version: version.version, refreshed_at: version.refreshedAt })
  }
  return out.sort((a, b) => b.refreshed_at.localeCompare(a.refreshed_at) || a.id.localeCompare(b.id))
}

/**
 * GET /v1/changes?since=2026-11-01: datasets whose content was refreshed on or
 * after a day, newest first. Keep the `version` you last saw for a dataset; it
 * changes exactly when the data does.
 */
export async function listChanges(ctx: HandlerContext): Promise<CoreResponse> {
  const params = ctx.url.searchParams
  rejectUnknown(params, new Set(['since', 'limit', 'offset']))
  const since = params.get('since')
  if (since && !/^\d{4}-\d{2}(-\d{2})?$/.test(since)) throw new Problem('invalid_parameter', '`since` must be a date, YYYY-MM-DD.', { parameter: 'since' })
  const limit = integerParam(params, 'limit', 100, 1, 500)
  const offset = integerParam(params, 'offset', 0, 0, 1_000_000)
  const all = changes(ctx.hidden, since)
  const data = all.slice(offset, offset + limit).map((change) => ({ ...change, links: { dataset: `${ctx.origin}/v1/datasets/${change.id}` } }))
  const links = pageLinks(ctx.url, { limit, offset, total: all.length })
  return json(
    { data, meta: { total: all.length, returned: data.length, limit, offset }, links: { ...links, feed: `${ctx.origin}/v1/changes.atom` } },
    { headers: { Link: linkHeader([[links.next as string | null, 'next']]), 'X-Total-Count': String(all.length) } },
  )
}

const xml = (text: string): string => text.replace(/[<>&"']/g, (char) => `&#${char.charCodeAt(0)};`)

/** The same list as an Atom feed, so a feed reader or a scheduled job can watch for refreshed data without a key. */
export function changesFeed(apiOrigin: string, withheld: ReadonlySet<string> = new Set()): string {
  const entries = changes(withheld, null).slice(0, 100)
  const updated = entries[0]?.refreshed_at ?? '1970-01-01'
  const stamp = (day: string) => `${day.length === 7 ? `${day}-01` : day}T00:00:00Z`
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    '  <title>developing-country.org: refreshed datasets</title>',
    `  <id>${apiOrigin}/v1/changes.atom</id>`,
    `  <link rel="self" href="${apiOrigin}/v1/changes.atom"/>`,
    `  <updated>${stamp(updated)}</updated>`,
    ...entries.map((entry) =>
      [
        '  <entry>',
        `    <id>${apiOrigin}/v1/datasets/${entry.id}#${xml(entry.version)}</id>`,
        `    <title>${xml(entry.title)}</title>`,
        `    <updated>${stamp(entry.refreshed_at)}</updated>`,
        `    <link href="https://developing-country.org/data/${entry.id}"/>`,
        `    <summary>${xml(`${entry.id} was refreshed on ${entry.refreshed_at}. Version ${entry.version}.`)}</summary>`,
        '  </entry>',
      ].join('\n'),
    ),
    '</feed>',
    '',
  ].join('\n')
}

/**
 * Changes to the API itself, newest first. Add an entry with every change a
 * client could notice. Breaking changes go in a new version path (/v2); a
 * route is marked deprecated here and in the route table at least six months
 * before it is removed.
 */
export const CHANGELOG: Array<{ date: string; kind: 'added' | 'changed' | 'deprecated' | 'removed' | 'fixed'; summary: string }> = [
  { date: '2026-12-01', kind: 'added', summary: '`/v1/datasets/{id}/aggregate`: grouped counts, sums, means, minimums and maximums.' },
  { date: '2026-12-01', kind: 'added', summary: '`/v1/datasets/{id}/features`: GeoJSON features by bounding box, distance or property.' },
  { date: '2026-12-01', kind: 'added', summary: '`/v1/changes` and `/v1/changes.atom`: which datasets were refreshed, and `version` on every dataset.' },
  { date: '2026-12-01', kind: 'added', summary: 'Monthly quota per organisation, with `429 quota_exceeded`; a per-address limit on calls without a key.' },
  { date: '2026-12-01', kind: 'added', summary: '`/v1/health`, `/v1/changelog` and `/v1/llms.txt`.' },
  { date: '2026-11-30', kind: 'added', summary: 'First release: datasets, dataset metadata, rows as JSON and CSV, OpenAPI 3.1.' },
]
