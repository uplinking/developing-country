// The funding dashboard's own copies of the ledger. The full file is 7.7 MB and 40% of its download
// is the cited reports, which the page shows only on an opened row and in search. So the page
// first loads the ledger without them, and fetches them when a reader opens a row or searches.

type Json = Record<string, any>

/** The columns /dashboard/funding reads. Empty values are left out: absent and null read the same there. */
const PROJECT_FIELDS = ['id', 'name', 'sector', 'place']
const LINE_FIELDS = ['id', 'project_id', 'funder', 'funder_name', 'funder_type', 'origin', 'instrument', 'purpose']
const EVENT_FIELDS = ['id', 'line_id', 'date', 'stage', 'amount', 'currency', 'raw', 'basis', 'summary', 'notes', 'supplier', 'agency', 'evidence']

const pick = (row: Json, fields: string[]) => Object.fromEntries(fields.flatMap(f => row[f] == null || row[f] === '' ? [] : [[f, row[f]]]))

/** Projects, lines and events, with the number of reports on each event but not the reports. */
export function pageLedger(ledger: Json) {
  return {
    schema_version: 1,
    meta: ledger.meta,
    projects: ledger.projects.map((p: Json) => pick(p, PROJECT_FIELDS)),
    lines: ledger.lines.map((l: Json) => pick(l, LINE_FIELDS)),
    events: ledger.events.map((e: Json) => ({ ...pick(e, EVENT_FIELDS), report_count: e.reports?.length ?? 0 })),
    coverage: ledger.coverage,
  }
}

/** The cited reports and official records of every event, by event id. */
export function pageSources(ledger: Json) {
  return {
    schema_version: 1,
    meta: ledger.meta,
    sources: Object.fromEntries(ledger.events.map((e: Json) => [e.id, e.sources.map((s: Json) => pick(s, ['url', 'outlet', 'date', 'title', 'kind']))])),
  }
}
