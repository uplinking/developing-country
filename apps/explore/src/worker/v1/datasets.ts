// /v1 dataset catalogue, dataset metadata and table rows.
//
// Convention (see docs/DEVELOPER_API.md): resource paths, `field=value` filters,
// `fields` / `sort` / `limit` / `offset`, one `{ data, meta, links }` envelope.
// Rows come from the same bounded select as the MCP tool and the CSV export,
// through the TableData port, so there is still one way to read a table.

import { datasetPublisher, datasetReuseTerms, type DatasetReuseTerms, type IndicatorField } from '@developing-country/datasets'
import type { JsonObject, JsonValue } from '@developing-country/domain/json'
import versionManifest from '../../../../../scripts/dataset-versions.json' with { type: 'json' }
import type { AssetFc } from '../assets'
import { catalogEntries, type CatalogEntry } from '../ontology'
import type { QueryTableResult } from '../queryData'
import { citation, toCsv } from '../tableExport'
import { Problem, problemFromError } from './problem'

const SITE_ORIGIN = 'https://developing-country.org'
const TILE_ORIGIN = 'https://tiles.developing-country.org'
const EXPLORER_ORIGIN = 'https://explore.developing-country.org'

export const ROWS_DEFAULT_LIMIT = 1000
export const ROWS_MAX_LIMIT = 50_000
export const DATASETS_DEFAULT_LIMIT = 100
export const DATASETS_MAX_LIMIT = 500

/** Reads one Indicator Table with URL filters applied (legacy parameter names). */
export interface TableData {
  read(datasetId: string, params: URLSearchParams): Promise<{ entry: CatalogEntry; result: QueryTableResult }>
  /** Grouped totals: the bounded aggregate the MCP `query_data` tool uses. */
  aggregate(args: JsonObject): Promise<QueryTableResult>
}

/** Reads one GeoJSON file of a spatial dataset. */
export interface SpatialData {
  collection(path: string): Promise<AssetFc | null>
}

export interface HandlerContext {
  /** API origin the caller used, e.g. https://api.developing-country.org. */
  origin: string
  url: URL
  params: Record<string, string>
  accept: string
  tables: TableData
  spatial: SpatialData
  /** Dataset ids this caller may not read (withheld, or outside the key's list). They are left out of lists. */
  hidden: ReadonlySet<string>
}

export interface CoreResponse {
  body: string
  contentType: string
  headers?: Record<string, string>
  /** Dataset the call was about, for metering. */
  dataset?: string
}

type DatasetKind = 'table' | 'spatial'

interface Distribution {
  entity_id: string
  title: string
  format: 'geojson' | 'pmtiles'
  media_type: string
  url: string
  geometry: string
}

export interface SpatialLayer {
  id: string
  title: string
  path: string
  geometry: string
}

export interface CatalogueDataset {
  id: string
  kind: DatasetKind
  entry: CatalogEntry
  distributions: Distribution[]
  /** GeoJSON files the features endpoint can query; PMTiles-only datasets have none. */
  layers: SpatialLayer[]
}

interface ManifestVersion {
  datasetId: string
  checksum: string
  refreshedAt: string
}

const VERSIONS = new Map((versionManifest.versions as ManifestVersion[]).map((version) => [version.datasetId, version]))

/** The Dataset Version of a static dataset: its content checksum and the day its evidence was last refreshed. */
export function staticVersion(datasetId: string): { version: string; refreshedAt: string } | null {
  const found = VERSIONS.get(datasetId)
  return found ? { version: found.checksum, refreshedAt: found.refreshedAt } : null
}

function distributionOf(entry: CatalogEntry): Distribution | null {
  const base = { entity_id: entry.entity_id, title: entry.title, geometry: entry.geometry }
  if (entry.storage.kind === 'geojson') {
    return { ...base, format: 'geojson', media_type: 'application/geo+json', url: `${EXPLORER_ORIGIN}${entry.storage.path}` }
  }
  if (entry.storage.kind === 'pmtiles') {
    return { ...base, format: 'pmtiles', media_type: 'application/vnd.pmtiles', url: `${TILE_ORIGIN}/${entry.storage.file}` }
  }
  return null
}

let catalogueMemo: Map<string, CatalogueDataset> | null = null

/** Every dataset the API serves: Indicator Tables, and spatial datasets with a public file. */
export function catalogue(): Map<string, CatalogueDataset> {
  if (catalogueMemo) return catalogueMemo
  const out = new Map<string, CatalogueDataset>()
  const entries = catalogEntries()
  for (const entry of entries) {
    if (entry.storage.kind !== 'table') continue
    for (const id of entry.dataset_ids) out.set(id, { id, kind: 'table', entry, distributions: [], layers: [] })
  }
  for (const entry of entries) {
    const distribution = distributionOf(entry)
    if (!distribution) continue
    for (const id of entry.dataset_ids) {
      const existing = out.get(id)
      if (existing?.kind === 'table') continue
      const dataset = existing ?? { id, kind: 'spatial' as const, entry, distributions: [], layers: [] }
      dataset.distributions.push(distribution)
      if (entry.storage.kind === 'geojson' && !dataset.layers.some((layer) => layer.path === (entry.storage as { path: string }).path)) {
        dataset.layers.push({ id: entry.entity_id, title: entry.title, path: entry.storage.path, geometry: entry.geometry })
      }
      if (!existing) out.set(id, dataset)
    }
  }
  catalogueMemo = new Map([...out].sort(([a], [b]) => a.localeCompare(b)))
  return catalogueMemo
}

export function publisherOf(dataset: CatalogueDataset): JsonObject {
  try {
    const publisher = datasetPublisher(dataset.id)
    return { id: publisher.id, name: publisher.name, type: publisher.type.id }
  } catch {
    return { id: null, name: dataset.entry.sources[0]?.publisher ?? dataset.entry.source, type: null }
  }
}

export function licenceOf(datasetId: string): DatasetReuseTerms | null {
  try {
    return datasetReuseTerms(datasetId)
  } catch {
    return null
  }
}

function datasetLinks(origin: string, dataset: CatalogueDataset): JsonObject {
  const id = encodeURIComponent(dataset.id)
  const self = `${origin}/v1/datasets/${id}`
  return {
    self,
    ...(dataset.kind === 'table' ? { rows: `${self}/rows`, csv: `${self}/rows.csv`, aggregate: `${self}/aggregate` } : {}),
    ...(dataset.layers.length ? { features: `${self}/features` } : {}),
    web: `${SITE_ORIGIN}/data/${id}`,
  }
}

export function summary(origin: string, dataset: CatalogueDataset): JsonObject {
  const { entry } = dataset
  return {
    id: dataset.id,
    kind: dataset.kind,
    title: entry.title,
    description: entry.description,
    publisher: publisherOf(dataset),
    licence: licenceOf(dataset.id) as JsonValue,
    vintage: entry.vintage,
    refreshed_at: staticVersion(dataset.id)?.refreshedAt ?? entry.refreshed_at ?? null,
    version: staticVersion(dataset.id)?.version ?? null,
    freshness: entry.freshness.status,
    links: datasetLinks(origin, dataset),
  }
}

export function integerParam(params: URLSearchParams, name: string, fallback: number, min: number, max: number): number {
  const raw = params.get(name)
  if (raw === null || raw === '') return fallback
  const value = Number(raw)
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Problem('invalid_parameter', `\`${name}\` must be a whole number from ${min} to ${max}.`, { parameter: name, min, max })
  }
  return value
}

export function listParam(params: URLSearchParams, name: string): string[] | null {
  const raw = params.get(name)
  if (raw === null) return null
  const values = raw.split(',').map((part) => part.trim()).filter(Boolean)
  if (values.length === 0) throw new Problem('invalid_parameter', `\`${name}\` must list at least one name.`, { parameter: name })
  return values
}

export function pageLinks(url: URL, page: { limit: number; offset: number; total: number }): JsonObject {
  const at = (offset: number) => {
    const next = new URL(url)
    next.searchParams.set('limit', String(page.limit))
    next.searchParams.set('offset', String(offset))
    return next.toString()
  }
  return {
    self: url.toString(),
    first: at(0),
    prev: page.offset > 0 ? at(Math.max(0, page.offset - page.limit)) : null,
    next: page.offset + page.limit < page.total ? at(page.offset + page.limit) : null,
  }
}

/** RFC 8288 Link header for the pagination and provenance links that exist. */
export function linkHeader(links: Array<[string | null | undefined, string]>): string {
  return links.filter(([href]) => href).map(([href, rel]) => `<${href}>; rel="${rel}"`).join(', ')
}

export function json(body: JsonObject, extra: Partial<CoreResponse> = {}): CoreResponse {
  return { body: JSON.stringify(body), contentType: 'application/json; charset=utf-8', ...extra }
}

const DATASET_LIST_PARAMS = new Set(['q', 'kind', 'publisher', 'licence_status', 'updated_since', 'sort', 'fields', 'limit', 'offset'])
const DATASET_SORTS = new Set(['id', 'title', 'refreshed_at'])
const SUMMARY_FIELDS = ['id', 'kind', 'title', 'description', 'publisher', 'licence', 'vintage', 'refreshed_at', 'version', 'freshness', 'links']

export function rejectUnknown(params: URLSearchParams, allowed: Set<string>): void {
  for (const key of params.keys()) {
    if (!allowed.has(key)) {
      throw new Problem('unknown_parameter', `\`${key}\` is not a parameter of this endpoint.`, { parameter: key, valid_parameters: [...allowed] })
    }
  }
}

export async function listDatasets(ctx: HandlerContext): Promise<CoreResponse> {
  const params = ctx.url.searchParams
  rejectUnknown(params, DATASET_LIST_PARAMS)
  const limit = integerParam(params, 'limit', DATASETS_DEFAULT_LIMIT, 1, DATASETS_MAX_LIMIT)
  const offset = integerParam(params, 'offset', 0, 0, 1_000_000)
  const kind = params.get('kind')
  if (kind && kind !== 'table' && kind !== 'spatial') {
    throw new Problem('invalid_parameter', '`kind` must be `table` or `spatial`.', { parameter: 'kind', allowed: ['table', 'spatial'] })
  }
  const fields = listParam(params, 'fields')
  const unknownField = fields?.find((field) => !SUMMARY_FIELDS.includes(field))
  if (unknownField) {
    throw new Problem('invalid_parameter', `\`${unknownField}\` is not a dataset field.`, { parameter: 'fields', valid_fields: SUMMARY_FIELDS })
  }
  const sort = (listParam(params, 'sort') ?? ['id']).map((part) => ({ key: part.replace(/^-/, ''), descending: part.startsWith('-') }))
  const badSort = sort.find((part) => !DATASET_SORTS.has(part.key))
  if (badSort) {
    throw new Problem('invalid_parameter', `Datasets cannot be sorted by \`${badSort.key}\`.`, { parameter: 'sort', valid_fields: [...DATASET_SORTS] })
  }

  const needle = params.get('q')?.trim().toLowerCase()
  const publisher = params.get('publisher')
  const licenceStatus = params.get('licence_status')
  const since = params.get('updated_since')
  if (since && !/^\d{4}-\d{2}(-\d{2})?$/.test(since)) {
    throw new Problem('invalid_parameter', '`updated_since` must be a date, YYYY-MM-DD.', { parameter: 'updated_since' })
  }
  let rows = [...catalogue().values()].filter((dataset) => !ctx.hidden.has(dataset.id)).map((dataset) => summary(ctx.origin, dataset))
  if (since) rows = rows.filter((row) => String(row.refreshed_at ?? '') >= since)
  if (kind) rows = rows.filter((row) => row.kind === kind)
  if (publisher) rows = rows.filter((row) => (row.publisher as JsonObject).id === publisher)
  if (licenceStatus) rows = rows.filter((row) => (row.licence as JsonObject | null)?.status === licenceStatus)
  if (needle) {
    rows = rows.filter((row) => `${String(row.id)} ${String(row.title)} ${String(row.description)}`.toLowerCase().includes(needle))
  }
  rows.sort((a, b) => {
    for (const { key, descending } of sort) {
      const order = String(a[key] ?? '').localeCompare(String(b[key] ?? ''))
      if (order !== 0) return descending ? -order : order
    }
    return 0
  })

  const total = rows.length
  const data = rows.slice(offset, offset + limit).map((row) => (fields ? Object.fromEntries(fields.map((field) => [field, row[field]!])) : row))
  const links = pageLinks(ctx.url, { limit, offset, total })
  return json(
    { data, meta: { total, returned: data.length, limit, offset }, links },
    { headers: { Link: linkHeader([[links.next as string | null, 'next'], [links.prev as string | null, 'prev']]), 'X-Total-Count': String(total) } },
  )
}

export function datasetOr404(id: string): CatalogueDataset {
  const dataset = catalogue().get(id)
  if (!dataset) throw new Problem('unknown_dataset', `No dataset has the id \`${id}\`. List them at /v1/datasets.`, { dataset_id: id })
  return dataset
}

export function fieldSchema(fields: readonly IndicatorField[]): JsonObject[] {
  return fields.map((field) => ({ id: field.id, label: field.label, role: field.role, type: field.type, unit: field.unit ?? null }))
}

function sourcesOf(entry: CatalogEntry): JsonObject[] {
  return entry.sources.map((source) => ({
    id: source.id,
    name: source.name,
    publisher: source.publisher,
    url: source.url,
    licence: source.licence,
    licence_status: source.licence_status,
    vintage: source.vintage,
    refreshed_at: source.refreshed_at,
  }))
}

export async function getDataset(ctx: HandlerContext): Promise<CoreResponse> {
  rejectUnknown(ctx.url.searchParams, new Set())
  const dataset = datasetOr404(ctx.params.id!)
  const base = summary(ctx.origin, dataset)
  const licence = licenceOf(dataset.id)
  const links = base.links as JsonObject
  const headers = {
    Link: linkHeader([
      [licence?.licence?.url, 'license'],
      [licence && !licence.licence ? licence.terms_url : null, 'terms-of-service'],
      [links.web as string, 'alternate'],
    ]),
  }
  if (dataset.kind === 'spatial') {
    return json(
      {
        data: { ...base, distributions: dataset.distributions as unknown as JsonValue, layers: dataset.layers.map((layer) => ({ id: layer.id, title: layer.title, geometry: layer.geometry })), sources: sourcesOf(dataset.entry) },
        links: { self: links.self!, collection: `${ctx.origin}/v1/datasets`, ...(links.features ? { features: links.features } : {}) },
      },
      { headers, dataset: dataset.id },
    )
  }

  // A scheduled archive (quarter-hourly electricity) cannot be read without a
  // date window, so its schema and row count are reported as unknown here.
  let table: QueryTableResult | null = null
  try {
    table = (await ctx.tables.read(dataset.id, new URLSearchParams())).result
  } catch (error) {
    if (problemFromError(error).code !== 'date_range_required') throw error
  }
  const version = table?.dataset_versions?.[0]
  const publisher = String((base.publisher as JsonObject).name)
  return json(
    {
      data: {
        ...base,
        row_count: table?.total_count ?? null,
        fields: table ? fieldSchema(table.field_schema) : null,
        requires: table ? null : 'A `report_date` window of at most 31 days, for example ?report_date.gte=2026-11-01&report_date.lte=2026-11-14',
        version: version?.versionId ?? staticVersion(dataset.id)?.version ?? null,
        citation: citation({ title: dataset.entry.title, publisher, datasetId: dataset.id, versionId: version?.versionId, accessed: new Date().toISOString().slice(0, 10) }),
        sources: sourcesOf(dataset.entry),
      },
      links: { self: links.self!, collection: `${ctx.origin}/v1/datasets`, rows: links.rows!, csv: links.csv!, aggregate: links.aggregate! },
    },
    { headers, dataset: dataset.id },
  )
}

const ROW_RESERVED = new Set(['fields', 'sort', 'limit', 'offset', 'version', 'format'])

type RowFormat = 'json' | 'csv'

function rowFormat(ctx: HandlerContext, forced: RowFormat | null): RowFormat {
  if (forced) return forced
  const format = ctx.url.searchParams.get('format')
  if (format === 'json' || format === 'csv') return format
  if (format) throw new Problem('not_acceptable', '`format` must be `json` or `csv`.', { parameter: 'format', allowed: ['json', 'csv'] })
  return /text\/csv/i.test(ctx.accept) && !/application\/json/i.test(ctx.accept) ? 'csv' : 'json'
}

async function rows(ctx: HandlerContext, forced: RowFormat | null): Promise<CoreResponse> {
  const dataset = datasetOr404(ctx.params.id!)
  if (dataset.kind !== 'table') {
    throw new Problem('not_a_table', `\`${dataset.id}\` is a spatial dataset. Use the links under \`distributions\` on the dataset.`, { dataset_id: dataset.id })
  }
  const params = ctx.url.searchParams
  const format = rowFormat(ctx, forced)
  const limit = integerParam(params, 'limit', ROWS_DEFAULT_LIMIT, 1, ROWS_MAX_LIMIT)
  const offset = integerParam(params, 'offset', 0, 0, ROWS_MAX_LIMIT)
  if (params.has('order_by')) {
    throw new Problem('unknown_parameter', 'Use `sort` to order rows, for example ?sort=-year.', { parameter: 'order_by', reserved: [...ROW_RESERVED] })
  }

  // The select grammar is shared with /api/tables; only the names differ.
  const select = new URLSearchParams()
  for (const [key, value] of params) {
    if (key === 'limit' || key === 'offset' || key === 'format') continue
    select.append(key === 'sort' ? 'order_by' : key, value)
  }
  let result: QueryTableResult
  try {
    result = (await ctx.tables.read(dataset.id, select)).result
  } catch (error) {
    const problem = problemFromError(error)
    if (problem.code === 'unknown_parameter') {
      throw new Problem('unknown_parameter', problem.detail, { ...problem.extras, reserved: [...ROW_RESERVED] })
    }
    throw problem
  }

  const total = result.total_count
  const page = result.rows.slice(offset, offset + limit)
  const self = `${ctx.origin}/v1/datasets/${encodeURIComponent(dataset.id)}`
  const licence = licenceOf(dataset.id)
  const version = result.dataset_versions?.[0]?.versionId ?? staticVersion(dataset.id)?.version ?? null
  const links = pageLinks(ctx.url, { limit, offset, total })
  const headers: Record<string, string> = {
    Link: linkHeader([
      [links.next as string | null, 'next'],
      [links.prev as string | null, 'prev'],
      [self, 'describedby'],
      [licence?.licence?.url, 'license'],
      [licence && !licence.licence ? licence.terms_url : null, 'terms-of-service'],
    ]),
    'X-Total-Count': String(total),
  }
  if (licence) headers['X-Licence-Status'] = licence.status
  if (version) headers['X-Dataset-Version'] = version

  if (format === 'csv') {
    return {
      body: toCsv(result.field_schema, page),
      contentType: 'text/csv; charset=utf-8',
      headers: { ...headers, 'Content-Disposition': `attachment; filename="${dataset.id}.csv"` },
      dataset: dataset.id,
    }
  }
  return json(
    {
      data: page,
      meta: {
        dataset_id: dataset.id,
        total,
        returned: page.length,
        limit,
        offset,
        fields: fieldSchema(result.field_schema),
        version,
        vintage: dataset.entry.vintage,
        publisher: String(publisherOf(dataset).name),
        licence: licence ? { status: licence.status, label: licence.label, name: licence.licence?.name ?? null, url: licence.licence?.url ?? licence.terms_url, attribution: licence.attribution } : null,
      },
      links: { ...links, dataset: self, csv: `${self}/rows.csv${ctx.url.search}` },
    },
    { headers, dataset: dataset.id },
  )
}

export const getRows = (ctx: HandlerContext) => rows(ctx, null)
export const getRowsCsv = (ctx: HandlerContext) => rows(ctx, 'csv')
