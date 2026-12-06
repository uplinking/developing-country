import { describe, expect, test } from 'bun:test'
import { datasetStructuredData, figureHeading, formatFigure, jsonLd, sourcePublishers } from './lib/datasetFigures'
import { llmsTxt } from './lib/llmsTxt'

describe('dataset figures', () => {
  test('groups and rounds measured numbers but leaves years and labels as published', () => {
    expect(formatFigure(2446000, { type: 'integer' })).toBe('2,446,000')
    expect(formatFigure(1234.567, { type: 'number' })).toBe('1,235')
    expect(formatFigure(12.345, { type: 'number' })).toBe('12.3')
    expect(formatFigure(3.14159, { type: 'number' })).toBe('3.14')
    expect(formatFigure(0.012345, { type: 'number' })).toBe('0.012')
    expect(formatFigure(2024, { type: 'year' })).toBe('2024')
    expect(formatFigure('2024-Q3', { type: 'period' })).toBe('2024-Q3')
    expect(formatFigure(null, { type: 'number' })).toBe('–')
  })

  test('puts the unit in the column heading', () => {
    expect(figureHeading({ label: 'Estimated population', unit: 'people' })).toBe('Estimated population (people)')
    expect(figureHeading({ label: 'Geography' })).toBe('Geography')
  })

  test('names each source publisher once', () => {
    expect(sourcePublishers([{ publisher: 'World Bank' }, { publisher: 'DCS' }, { publisher: 'World Bank' }])).toEqual(['World Bank', 'DCS'])
  })
})

describe('dataset structured data', () => {
  const input = {
    path: '/data/population-estimates-district',
    title: 'Mid-year population estimates',
    description: 'Registrar General mid-year population estimates by district and sex for 2020 to 2024.',
    publisherName: 'Department of Census and Statistics',
    licenceUrl: 'https://example.org/terms',
    versionId: 'dsv_abc',
    refreshedAt: '2026-11-01T00:00:00.000Z',
    vintage: '2020–2024',
    sources: [{ name: 'Mid-year population', publisher: 'DCS', url: 'https://www.statistics.gov.lk/' }],
    download: { csvUrl: 'https://explore.developing-country.org/api/tables/x.csv', metadataUrl: 'https://explore.developing-country.org/api/tables/x' },
    figures: {
      presetId: 'population-2024',
      title: 'Mid-year population by district',
      description: 'Mid-year population estimates for 2024.',
      columns: [
        { field: 'geography_name', label: 'Geography', type: 'string' as const },
        { field: 'population', label: 'Estimated population', unit: 'people', type: 'integer' as const },
      ],
      rows: [['Colombo', 2446000]],
      total: 26,
      truncated: false,
    },
  }

  test('describes the table as a schema.org Dataset with its CSV and licence', () => {
    const data = datasetStructuredData(input)
    expect(data['@type']).toBe('Dataset')
    expect(data.url).toBe('https://developing-country.org/data/population-estimates-district')
    expect(data.license).toBe('https://example.org/terms')
    expect(data.isAccessibleForFree).toBe(true)
    expect(data.temporalCoverage).toBe('2020/2024')
    expect(data.variableMeasured).toEqual([{ '@type': 'PropertyValue', name: 'Estimated population', unitText: 'people' }])
    expect(data.distribution).toContainEqual({ '@type': 'DataDownload', encodingFormat: 'text/csv', contentUrl: input.download.csvUrl })
  })

  test('omits what a dataset lacks', () => {
    const data = datasetStructuredData({ ...input, vintage: 'Census 2012 and Census 2024', download: null, figures: null, sources: [] })
    expect(data.temporalCoverage).toBeUndefined()
    expect(data.distribution).toBeUndefined()
    expect(data.variableMeasured).toBeUndefined()
    expect(data.isBasedOn).toBeUndefined()
  })

  test('cannot close its own script tag', () => {
    expect(jsonLd({ name: '</script><script>alert(1)</script>' })).not.toContain('</script>')
  })
})

describe('llms.txt', () => {
  const entry = (id: string, format: 'analysis' | 'dataset_note', title: string, dek?: string) => ({
    id,
    data: { format, analysisKind: 'essay' as const, title, dek },
  })

  test('lists every dataset page with its summary, and the open CSV door', () => {
    const text = llmsTxt([
      entry('population-estimates-district', 'dataset_note', 'Mid-year population estimates', 'Population by district.'),
      entry('ccpi-monthly', 'dataset_note', 'Colombo consumer prices'),
      entry('debt-essay', 'analysis', 'Where the debt went', 'An essay.'),
    ])
    expect(text.startsWith('# developing-country.org\n\n> ')).toBe(true)
    expect(text).toContain('- [Mid-year population estimates](https://developing-country.org/data/population-estimates-district): Population by district.')
    expect(text).toContain('- [Colombo consumer prices](https://developing-country.org/data/ccpi-monthly)\n')
    expect(text).toContain('https://explore.developing-country.org/api/tables')
    expect(text).toContain('## Analysis')
    expect(text.indexOf('Colombo consumer prices')).toBeLessThan(text.indexOf('Mid-year population'))
  })
})
