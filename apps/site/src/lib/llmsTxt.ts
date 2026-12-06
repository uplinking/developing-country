import type { ArticleFields } from './content'

const SITE_URL = 'https://developing-country.org'
const EXPLORER_URL = 'https://explore.developing-country.org'

type Entry = { id: string; data: Pick<ArticleFields, 'format' | 'analysisKind' | 'title' | 'dek'> }

/** One line per link, as llmstxt.org lays it out: "- [Title](url): what it holds". */
function link(title: string, url: string, note?: string | null): string {
  const clean = (text: string) => text.replace(/\s+/g, ' ').trim()
  const detail = note?.trim() ? `: ${clean(note)}` : ''
  return `- [${clean(title).replace(/[[\]]/g, '')}](${url})${detail}`
}

/**
 * /llms.txt: a plain map of the site for AI assistants and answer engines, pointing them
 * at the pages that state the figures (dataset notes) and the ways to fetch the data.
 */
export function llmsTxt(articles: readonly Entry[]): string {
  const notes = articles
    .filter((entry) => entry.data.format === 'dataset_note')
    .sort((left, right) => left.data.title.localeCompare(right.data.title))
  const essays = articles
    .filter((entry) => entry.data.format === 'analysis' && entry.data.analysisKind === 'essay')
    .sort((left, right) => left.data.title.localeCompare(right.data.title))
  return [
    '# developing-country.org',
    '',
    '> Sri Lanka’s public statistics, brought together from official publishers with the source, vintage and licence on every table.',
    '',
    'Each dataset page states its headline figures in a plain table, names its publishers and links to the original source. Cite the dataset page and its original publisher. Every table also downloads as CSV with no account or key.',
    '',
    '## Data',
    '',
    link('All datasets', `${SITE_URL}/data`, 'every table, searchable by subject, place and field'),
    link('Download tables as CSV', `${EXPLORER_URL}/api/tables`, 'JSON list of every table with its CSV and metadata URLs; no key needed'),
    link('Data API guide', `${SITE_URL}/api`, 'filters, columns and examples in R and Python'),
    link('Connect an AI assistant', `${SITE_URL}/connect`, 'the MCP connector for Claude, ChatGPT and others (sign-in required)'),
    '',
    '## Datasets',
    '',
    ...notes.map((entry) => link(entry.data.title, `${SITE_URL}/data/${entry.id}`, entry.data.dek)),
    ...(essays.length ? ['', '## Analysis', '', ...essays.map((entry) => link(entry.data.title, `${SITE_URL}/analysis/${entry.id}`, entry.data.dek))] : []),
    '',
    '## Optional',
    '',
    link('About', `${SITE_URL}/about`),
    link('Terms', `${SITE_URL}/terms`),
    '',
  ].join('\n')
}
