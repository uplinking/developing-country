import { parseIndicatorTable, type IndicatorTableV1 } from '../../datasets/src/table'
import { digest, latestKey, readJson, readPublished, readTable, tableSchema, type DatasetSnapshot, type SourceSnapshot, type Partition, type ObjectRef } from './storage'

export interface ApiAdapter {
  id: string; datasetIds: readonly string[]; startDate: string; timeZone: string;
  lookbackDays: number; backfillDaysPerRun: number; maxResponseBytes: number;
  requests(date: string): { id: string; url: string }[];
  normalize(date: string, responses: Record<string, unknown>): IndicatorTableV1[];
}
export interface Store {
  get(key: string): Promise<{ etag: string; arrayBuffer(): Promise<ArrayBuffer> } | null>;
  put(key: string, value: string, options?: { onlyIf?: { etagMatches?: string; etagDoesNotMatch?: string } }): Promise<unknown | null>;
}
/** A failure another attempt cannot fix. Durable steps stop retrying when they see one. */
export class PermanentFailure extends Error { override readonly name = 'PermanentFailure' }
export interface StepPolicy { retries: { limit: number; delay: number; backoff: 'constant' | 'linear' | 'exponential' }; timeout: number }
/** Runs one named unit of work under a retry policy and remembers its result, so a resumed run does not repeat it. */
export interface DurableSteps { run<T>(name: string, policy: StepPolicy, work: () => Promise<T>): Promise<T> }
export interface IngestDependencies { store: Store; fetcher: typeof fetch; steps: DurableSteps }
/** `scheduledTime` is the ISO time of the trigger; `requestedDates` is set only for an operator replay. */
export interface RunRequest { scheduledTime: string; runId: string; requestedDates?: string[] }
export interface RunPlan { startedAt: string; base: { etag: string; ref: ObjectRef | null } | null; dates: string[]; schemas: Record<string, string> }
export interface RawResponse extends ObjectRef { requestId: string }
export interface StagedTable { datasetId: string; schema: string; partition: Partition }
export interface RunRecord {
  sourceId: string; startedAt: string; finishedAt: string; status: 'succeeded' | 'partial';
  dates: string[]; accepted: string[]; failures: { date: string; reason: string }[]; changed: boolean;
}
// Delays and timeouts are milliseconds. A date that still fails is recorded and revisited by a later run,
// so retries only need to outlast a brief outage, not a late report.
export const stepPolicies = {
  plan: { retries: { limit: 3, delay: 5_000, backoff: 'exponential' }, timeout: 60_000 },
  fetch: { retries: { limit: 3, delay: 30_000, backoff: 'exponential' }, timeout: 120_000 },
  normalise: { retries: { limit: 2, delay: 5_000, backoff: 'constant' }, timeout: 60_000 },
  write: { retries: { limit: 5, delay: 5_000, backoff: 'exponential' }, timeout: 60_000 },
  publish: { retries: { limit: 5, delay: 5_000, backoff: 'exponential' }, timeout: 120_000 },
  record: { retries: { limit: 5, delay: 5_000, backoff: 'exponential' }, timeout: 60_000 },
} as const satisfies Record<string, StepPolicy>
const prefixFor = (sourceId: string) => `ingestion/v1/${sourceId}`
const runKeyFor = (sourceId: string, request: RunRequest) => `${prefixFor(sourceId)}/runs/${request.scheduledTime}-${request.runId}.json`
const shift = (date: string, days: number) => new Date(Date.parse(date) + days * 86400000).toISOString().slice(0, 10)
function sourceDate(adapter: ApiAdapter, now: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: adapter.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const part = (type: string) => parts.find(p => p.type === type)!.value
  return `${part('year')}-${part('month')}-${part('day')}`
}
export function plannedDates(adapter: ApiAdapter, previous: SourceSnapshot | null, now: Date): string[] {
  const yesterday = shift(sourceDate(adapter, now), -1)
  const coverage = adapter.datasetIds.map(id => new Set(previous?.datasets.find(dataset => dataset.datasetId === id)?.partitions.map(p => p.date)))
  const dates = new Set<string>()
  // Revisit recent reports for upstream corrections; never ingest an unfinished day.
  for (let i = 0; i < adapter.lookbackDays; i++) {
    const date = shift(yesterday, -i)
    if (date >= adapter.startDate) dates.add(date)
  }
  const missing: string[] = []
  for (let date = adapter.startDate; date <= yesterday; date = shift(date, 1)) {
    if (!coverage.every(dates => dates.has(date)) && !dates.has(date)) missing.push(date)
  }
  // Rotate retries so a permanently absent early report cannot starve later gaps.
  const batches = Math.ceil(missing.length / adapter.backfillDaysPerRun)
  const offset = batches ? (Math.floor(now.getTime() / 21600000) % batches) * adapter.backfillDaysPerRun : 0
  missing.slice(offset, offset + adapter.backfillDaysPerRun).forEach(date => dates.add(date))
  return [...dates].sort()
}
async function immutable(store: Store, prefix: string, body: string): Promise<ObjectRef> {
  const checksum = await digest(body)
  const key = `${prefix}/${checksum.slice(7)}.json`
  await store.put(key, body, { onlyIf: { etagDoesNotMatch: '*' } })
  return { key, checksum }
}
async function boundedBody(response: Response, limit: number): Promise<string> {
  if (!response.ok) {
    const reason = `upstream_http_${response.status}`
    // Only a busy or broken upstream is worth another attempt in this run; a 404 report is not there yet.
    throw response.status >= 500 || [408, 425, 429].includes(response.status) ? new Error(reason) : new PermanentFailure(reason)
  }
  if (!response.body) throw new Error('empty_upstream_body')
  const reader = response.body.getReader(); const chunks: Uint8Array[] = []; let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break
      size += value.byteLength
      if (size > limit) throw new PermanentFailure('upstream_response_too_large')
      chunks.push(value)
    }
  } finally { await reader.cancel() }
  const bytes = new Uint8Array(size); let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length }
  return new TextDecoder().decode(bytes)
}
async function recordRun(store: Store, sourceId: string, runKey: string, run: { startedAt: string; [key: string]: unknown }) {
  await store.put(runKey, JSON.stringify(run))
  const key = `${prefixFor(sourceId)}/status.json`
  const old = await store.get(key)
  const prior = old ? JSON.parse(new TextDecoder().decode(await old.arrayBuffer())) : null
  if (!prior || prior.startedAt <= run.startedAt) await store.put(key, JSON.stringify(run), { onlyIf: old ? { etagMatches: old.etag } : { etagDoesNotMatch: '*' } })
  console.log(JSON.stringify(run))
}
/** Marks the run as started and fixes what it will do: the dates, and the publication it builds on. */
async function openRun(store: Store, adapter: ApiAdapter, request: RunRequest): Promise<RunPlan> {
  const now = new Date(request.scheduledTime)
  const startedAt = new Date().toISOString()
  await store.put(runKeyFor(adapter.id, request), JSON.stringify({ sourceId: adapter.id, startedAt, status: 'running' }))
  const pointer = await store.get(latestKey(adapter.id))
  // SAFETY: readPublished rejects any pointer body that does not reference this source's manifest.
  const base = pointer ? { etag: pointer.etag, ref: JSON.parse(new TextDecoder().decode(await pointer.arrayBuffer())) as ObjectRef | null } : null
  const previous = base ? await readPublished(store, adapter.id, base.ref) : null
  const dates = request.requestedDates ?? plannedDates(adapter, previous, now)
  if (request.requestedDates && (!Array.isArray(dates) || dates.length > 31 || new Set(dates).size !== dates.length || dates.some(date => !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) || shift(date, 0) !== date || date < adapter.startDate || date >= sourceDate(adapter, now)))) {
    throw new PermanentFailure('invalid_backfill_dates')
  }
  const schemas: Record<string, string> = {}
  for (const dataset of previous?.datasets ?? []) {
    if (adapter.datasetIds.includes(dataset.datasetId)) {
      const table = await readTable(store, dataset, [dataset.partitions.at(-1)!.date])
      schemas[dataset.datasetId] = tableSchema(table)
    }
  }
  return { startedAt, base, dates, schemas }
}
/** Archives each upstream response as received. A repeat with the same bytes lands on the same keys. */
async function fetchReport(deps: IngestDependencies, adapter: ApiAdapter, date: string, retrievedAt: string): Promise<RawResponse[]> {
  // Workers' global fetch refuses to run as a method, so it is called bare, never as `deps.fetcher(...)`.
  const { store, fetcher } = deps
  const prefix = prefixFor(adapter.id); const raws: RawResponse[] = []
  for (const request of adapter.requests(date)) {
    const body = await boundedBody(await fetcher(request.url, { signal: AbortSignal.timeout(25000) }), adapter.maxResponseBytes)
    const raw = await immutable(store, `${prefix}/raw/${date}/${request.id}`, body)
    await immutable(store, `${prefix}/receipts/${date}`, JSON.stringify({ ...raw, url: request.url, retrievedAt }))
    raws.push({ requestId: request.id, ...raw })
  }
  return raws
}
/** Rebuilds the day's tables from the archived responses. Everything it rejects is a property of the data, so it is permanent. */
async function normalizeReport(store: Store, adapter: ApiAdapter, date: string, raws: RawResponse[], schemas: Record<string, string>): Promise<IndicatorTableV1[]> {
  const responses: Record<string, unknown> = {}
  for (const raw of raws) {
    const object = await store.get(raw.key)
    if (!object) throw new Error('raw_response_missing')
    const body = new TextDecoder().decode(await object.arrayBuffer())
    if (await digest(body) !== raw.checksum) throw new PermanentFailure('raw_checksum_mismatch')
    try { responses[raw.requestId] = JSON.parse(body) } catch { throw new PermanentFailure('invalid_upstream_json') }
  }
  let tables: IndicatorTableV1[]
  try { tables = adapter.normalize(date, responses).map(parseIndicatorTable) } catch (error) { throw new PermanentFailure(error instanceof Error ? error.message : 'ingestion_failed') }
  if (tables.length !== adapter.datasetIds.length || new Set(tables.map(t => t.dataset_id)).size !== tables.length || tables.some(t => !adapter.datasetIds.includes(t.dataset_id) || t.country !== 'LK' || t.source_ids.join() !== adapter.id || !t.rows.length || t.rows.some(row => row.report_date !== date))) throw new PermanentFailure('adapter_contract_mismatch')
  for (const table of tables) {
    const expected = schemas[table.dataset_id]
    if (expected !== undefined && expected !== tableSchema(table)) throw new PermanentFailure('incompatible_dataset_schema: register a new dataset for changed fields or units')
  }
  return tables
}
/** Writes every table of the day or throws: a failed second write must not publish half a report. */
async function stageReport(store: Store, adapter: ApiAdapter, date: string, tables: IndicatorTableV1[]): Promise<StagedTable[]> {
  const staged: StagedTable[] = []
  for (const table of tables) {
    const ref = await immutable(store, `${prefixFor(adapter.id)}/tables/${table.dataset_id}/${date}`, JSON.stringify(table))
    staged.push({ datasetId: table.dataset_id, schema: tableSchema(table), partition: { ...ref, date, rowCount: table.rows.length } })
  }
  return staged
}
/** Publishes the staged partitions on top of the publication the plan saw. The result depends only on its inputs, so a repeat is safe. */
async function publishRun(store: Store, adapter: ApiAdapter, plan: RunPlan, staged: StagedTable[]): Promise<boolean> {
  const prefix = prefixFor(adapter.id)
  const previous = plan.base ? await readPublished(store, adapter.id, plan.base.ref) : null
  const byDataset = new Map(adapter.datasetIds.map(id => [id, new Map((previous?.datasets.find(d => d.datasetId === id)?.partitions ?? []).map(p => [p.date, p]))]))
  for (const item of staged) byDataset.get(item.datasetId)!.set(item.partition.date, item.partition)
  const datasets = []
  for (const [datasetId, parts] of byDataset) {
    const partitions = [...parts.values()].sort((a, b) => a.date.localeCompare(b.date))
    if (!partitions.length) continue
    const content = { datasetId, country: 'LK' as const, sourceIds: [adapter.id], partitions }
    const checksum = await digest(JSON.stringify(content))
    const old = previous?.datasets.find(d => d.datasetId === datasetId && d.checksum === checksum)
    let version = old ?? { ...content, checksum, versionId: `dsv_${checksum.slice(7, 39)}`,
      vintage: `${partitions[0]!.date}–${partitions.at(-1)!.date}`, refreshedAt: plan.startedAt,
      rowCount: partitions.reduce((n, p) => n + p.rowCount, 0) }
    const versionKey = `${prefix}/versions/${datasetId}/${version.versionId}.json`
    const created = await store.put(versionKey, JSON.stringify(version), { onlyIf: { etagDoesNotMatch: '*' } })
    if (!created) version = await readJson(store, versionKey) as DatasetSnapshot
    if (!version || version.checksum !== checksum) throw new PermanentFailure('immutable_version_conflict')
    datasets.push(version)
  }
  if (!datasets.some(d => previous?.datasets.find(p => p.datasetId === d.datasetId)?.versionId !== d.versionId)) return false
  const snapshot: SourceSnapshot = { schemaVersion: 1, sourceId: adapter.id, publishedAt: plan.startedAt, datasets }
  const ref = await immutable(store, `${prefix}/manifests`, JSON.stringify(snapshot))
  const committed = await store.put(latestKey(adapter.id), JSON.stringify(ref), { onlyIf: plan.base ? { etagMatches: plan.base.etag } : { etagDoesNotMatch: '*' } })
  if (!committed) {
    // A repeated attempt finds the pointer it already moved; any other manifest there is another writer's.
    // SAFETY: only the key is read, and anything but this run's own manifest key counts as a conflict.
    const current = await readJson(store, latestKey(adapter.id)) as ObjectRef | null
    if (current?.key !== ref.key) throw new PermanentFailure('concurrent_publication_retry_next_run')
  }
  return true
}
/**
 * One ingest of one source: plan, then fetch, normalise and write each report date, then publish and record.
 * Each of those is its own retried step. A date whose step gives up is recorded and the other dates still publish.
 */
export async function runIngest(deps: IngestDependencies, adapter: ApiAdapter, request: RunRequest): Promise<RunRecord> {
  const { store, steps } = deps
  const runKey = runKeyFor(adapter.id, request)
  const failures: { date: string; reason: string }[] = []
  let plan: RunPlan | undefined
  try {
    const opened = plan = await steps.run('plan', stepPolicies.plan, () => openRun(store, adapter, request))
    const schemas = { ...opened.schemas }; const staged: StagedTable[] = []; const accepted: string[] = []
    for (const date of opened.dates) {
      try {
        const raws = await steps.run(`fetch ${date}`, stepPolicies.fetch, () => fetchReport(deps, adapter, date, opened.startedAt))
        const tables = await steps.run(`normalise ${date}`, stepPolicies.normalise, () => normalizeReport(store, adapter, date, raws, schemas))
        const written = await steps.run(`write ${date}`, stepPolicies.write, () => stageReport(store, adapter, date, tables))
        for (const table of written) schemas[table.datasetId] = table.schema
        staged.push(...written); accepted.push(date)
      } catch (error) {
        failures.push({ date, reason: error instanceof Error ? error.message : 'ingestion_failed' })
      }
    }
    if (failures.length && !accepted.length) throw new Error('all_report_dates_failed')
    const changed = staged.length > 0 && await steps.run('publish', stepPolicies.publish, () => publishRun(store, adapter, opened, staged))
    return await steps.run('record run', stepPolicies.record, async () => {
      const run: RunRecord = { sourceId: adapter.id, startedAt: opened.startedAt, finishedAt: new Date().toISOString(), status: failures.length ? 'partial' : 'succeeded', dates: opened.dates, accepted, failures, changed }
      await recordRun(store, adapter.id, runKey, { ...run })
      return run
    })
  } catch (error) {
    const startedAt = plan?.startedAt; const dates = plan?.dates
    await steps.run('record failure', stepPolicies.record, () => recordRun(store, adapter.id, runKey, { sourceId: adapter.id, startedAt: startedAt ?? new Date().toISOString(), finishedAt: new Date().toISOString(), status: 'failed', dates, failures, reason: error instanceof Error ? error.message : 'ingestion_failed' }))
    throw error
  }
}
/** One pass with no retries and no durability, for tests and one-off scripts. Production runs go through the IngestSource Workflow. */
export async function ingest(store: Store, adapter: ApiAdapter, now = new Date(), fetcher: typeof fetch = fetch, requestedDates?: string[]) {
  const steps: DurableSteps = { run: (_name, _policy, work) => work() }
  return runIngest({ store, fetcher, steps }, adapter, { scheduledTime: now.toISOString(), runId: crypto.randomUUID(), requestedDates })
}
