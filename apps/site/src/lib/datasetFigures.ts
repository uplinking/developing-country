import type { DatasetFigureColumn, DatasetFigures, FigureValue } from './datasetCatalog'

const SITE_URL = 'https://developing-country.org'

/** Measured numbers are grouped and rounded for reading; years, periods and labels are left as published. */
export function formatFigure(value: FigureValue, column: Pick<DatasetFigureColumn, 'type'>): string {
  if (value === null) return '–'
  if (typeof value === 'boolean') return value ? 'Yes' : 'No'
  if (typeof value === 'string') return value
  if (column.type !== 'number' && column.type !== 'integer') return String(value)
  const magnitude = Math.abs(value)
  const maximumFractionDigits = Number.isInteger(value) || magnitude >= 1000 ? 0 : magnitude >= 10 ? 1 : magnitude >= 1 ? 2 : 3
  return value.toLocaleString('en-GB', { maximumFractionDigits })
}

export function isNumericColumn(column: Pick<DatasetFigureColumn, 'type'>): boolean {
  return column.type === 'number' || column.type === 'integer'
}

export function figureHeading(column: Pick<DatasetFigureColumn, 'label' | 'unit'>): string {
  return column.unit ? `${column.label} (${column.unit})` : column.label
}

/** Publishers of a dataset's sources, once each, in source order. */
export function sourcePublishers(sources: readonly { publisher: string }[]): string[] {
  return [...new Set(sources.map((source) => source.publisher))]
}

export interface DatasetStructuredDataInput {
  path: string
  title: string
  description: string
  publisherName: string
  licenceUrl: string
  versionId: string
  refreshedAt: string
  vintage: string
  sources: readonly { name: string; publisher: string; url: string }[]
  download: { csvUrl: string; metadataUrl: string } | null
  figures: DatasetFigures | null
}

/** "2012–2024" or "2024" as an ISO 8601 interval; free-text vintages give none. */
function temporalCoverage(vintage: string): string | undefined {
  const match = /^(\d{4})(?:\s*[–-]\s*(\d{4}))?$/.exec(vintage.trim())
  if (!match) return undefined
  return match[2] ? `${match[1]}/${match[2]}` : match[1]
}

/**
 * schema.org Dataset for a dataset page: what Google Dataset Search and other
 * crawlers read to list the table, its licence, its creator and its CSV.
 */
export function datasetStructuredData(input: DatasetStructuredDataInput): Record<string, unknown> {
  const url = new URL(input.path, SITE_URL).href
  const description = input.figures && input.description.length < 50
    ? `${input.description} ${input.figures.description}`
    : input.description
  const coverage = temporalCoverage(input.vintage)
  const measures = input.figures?.columns.filter(isNumericColumn) ?? []
  return {
    '@context': 'https://schema.org',
    '@type': 'Dataset',
    name: input.title,
    description,
    url,
    identifier: input.versionId,
    version: input.versionId,
    dateModified: input.refreshedAt,
    isAccessibleForFree: true,
    license: input.licenceUrl,
    creator: { '@type': 'Organization', name: input.publisherName },
    includedInDataCatalog: { '@type': 'DataCatalog', name: 'developing-country.org', url: `${SITE_URL}/data` },
    spatialCoverage: { '@type': 'Place', name: 'Sri Lanka' },
    ...(coverage ? { temporalCoverage: coverage } : {}),
    ...(measures.length
      ? { variableMeasured: measures.map((column) => ({ '@type': 'PropertyValue', name: column.label, ...(column.unit ? { unitText: column.unit } : {}) })) }
      : {}),
    ...(input.sources.length ? { isBasedOn: input.sources.map((source) => source.url) } : {}),
    ...(input.download
      ? {
          distribution: [
            { '@type': 'DataDownload', encodingFormat: 'text/csv', contentUrl: input.download.csvUrl },
            { '@type': 'DataDownload', encodingFormat: 'application/json', contentUrl: input.download.metadataUrl },
          ],
        }
      : {}),
  }
}

/** JSON for an inline <script type="application/ld+json">, safe against a "</script>" in any value. */
export function jsonLd(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c')
}
