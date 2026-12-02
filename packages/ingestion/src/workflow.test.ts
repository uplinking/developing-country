import { describe, expect, test } from 'bun:test'
import { stepPolicies, type ApiAdapter } from './pipeline'
import { readLatest } from './storage'
import { backfillFrom, instanceIdFor, runIngestSource, startIngestRuns, workflowRunStarter, type IngestSourceParams, type WorkflowInstances } from './workflow'
import { POWER_ID, ENERGY_ID, normalizePower, normalizeEnergy, tableFor } from './electricity'
import { scheduledSources } from './registry'
import { MemoryStore } from './testStore'
import { RecordingSteps } from './testSteps'

const adapter: ApiAdapter = {
  id: 'nso-generation-api', datasetIds: [POWER_ID, ENERGY_ID], startDate: '2026-09-11', timeZone: 'Asia/Colombo',
  lookbackDays: 2, backfillDaysPerRun: 1, maxResponseBytes: 10000,
  requests: date => [{ id: 'power', url: `https://example.test/power?date=${date}` }, { id: 'energy', url: `https://example.test/energy?date=${date}` }],
  normalize: (date, responses) => [tableFor(POWER_ID, normalizePower(responses.power, date)), tableFor(ENERGY_ID, normalizeEnergy(responses.energy, date))],
}
const tick = new Date('2026-09-13T00:23:00Z')

/** An upstream that answers with `status` for the first `failures` requests of `failDate`, then recovers. */
class Upstream {
  requests: string[] = []
  constructor(private failDate = '', private status = 503, private failures = 0) {}
  get fetcher(): typeof fetch {
    const upstream = this
    // Like the Workers global fetch, this refuses to be called as a method of another object.
    // SAFETY: the pipeline calls its fetcher with a URL string and an abort signal only.
    return (async function (this: Upstream | undefined, input: string | URL | Request) {
      if (this !== undefined) throw new TypeError('Illegal invocation')
      const url = new URL(String(input)); const date = url.searchParams.get('date')!
      upstream.requests.push(`${url.pathname} ${date}`)
      if (date === upstream.failDate && upstream.failures-- > 0) return new Response('unavailable', { status: upstream.status })
      return Response.json(url.pathname === '/power' ? [{ DateTime: `${date} 00:15:00`, BESS: -10 }] : [{ stationGroupName: 'Hydro', dateTime: `${date}T23:59:59`, energyGWh: 5 }])
    }) as typeof fetch
  }
}
/** Behaves like the Workflow binding: a taken id is refused, and every created instance runs once. */
class LocalWorkflow implements WorkflowInstances {
  instances = new Map<string, { params: IngestSourceParams; steps: RecordingSteps; done: Promise<unknown> }>()
  constructor(private store: MemoryStore, private upstream: Upstream) {}
  async create({ id, params }: { id: string; params: IngestSourceParams }) {
    if (this.instances.has(id)) throw new Error(`(instance.already_exists) instance with id ${id} already exists`)
    const steps = new RecordingSteps()
    const done = runIngestSource({ store: this.store, fetcher: this.upstream.fetcher, steps }, [adapter], params, id).catch((error: Error) => error)
    this.instances.set(id, { params, steps, done })
    return { id }
  }
}
function setup(upstream = new Upstream()) {
  const store = new MemoryStore(); const workflow = new LocalWorkflow(store, upstream)
  return { store, upstream, workflow, starter: workflowRunStarter(workflow) }
}
const keys = (store: MemoryStore, part: string) => [...store.objects.keys()].filter(key => key.includes(part))

describe('starting IngestSource runs from the cron', () => {
  test('a tick delivered twice starts one run and ingests once', async () => {
    const { store, upstream, workflow, starter } = setup()
    const first = await startIngestRuns(starter, [adapter.id], tick)
    const again = await startIngestRuns(starter, [adapter.id], tick)
    expect(first).toEqual([{ sourceId: adapter.id, instanceId: 'nso-generation-api-2026-09-13T00-23-00-000Z', outcome: 'started' }])
    expect(again).toEqual([{ ...first[0]!, outcome: 'already_started' }])
    await Promise.all([...workflow.instances.values()].map(instance => instance.done))
    expect(workflow.instances.size).toBe(1)
    expect(upstream.requests.length).toBe(4)
    expect(keys(store, '/runs/')).toEqual(['ingestion/v1/nso-generation-api/runs/2026-09-13T00:23:00.000Z-nso-generation-api-2026-09-13T00-23-00-000Z.json'])
    expect((await readLatest(store, adapter.id))!.datasets[0]!.partitions.map(p => p.date)).toEqual(['2026-09-11', '2026-09-12'])
  })
  test('the next tick is a new run', async () => {
    const { workflow, starter } = setup()
    await startIngestRuns(starter, [adapter.id], tick)
    const next = await startIngestRuns(starter, [adapter.id], new Date('2026-09-13T06:23:00Z'))
    expect(next[0]!.outcome).toBe('started')
    expect(workflow.instances.size).toBe(2)
  })
  test('any other refusal from Workflows fails the trigger instead of passing as a duplicate', async () => {
    const starter = workflowRunStarter({ create: async () => { throw new Error('rate limited') } })
    await expect(startIngestRuns(starter, [adapter.id], tick)).rejects.toThrow('could not be started')
  })
  test('instance ids fit Workflows limits for every registered source', () => {
    for (const source of scheduledSources) expect(instanceIdFor(source.id, tick)).toMatch(/^[a-zA-Z0-9_][a-zA-Z0-9-_]{0,99}$/)
    expect(() => instanceIdFor('x'.repeat(90), tick)).toThrow('instance id')
  })
  test('backfill variables start one replay run with the requested dates', async () => {
    const { store, workflow, starter } = setup()
    const backfill = backfillFrom({ BACKFILL_SOURCE: adapter.id, BACKFILL_FROM: '2026-09-11', BACKFILL_TO: '2026-09-13' }, [adapter.id, 'another-source'])
    const runs = await startIngestRuns(starter, [adapter.id, 'another-source'], new Date('2026-09-20T00:23:00Z'), backfill)
    expect(runs.map(run => run.sourceId)).toEqual([adapter.id])
    const instance = workflow.instances.get(runs[0]!.instanceId)!
    expect(instance.params.dates).toEqual(['2026-09-11', '2026-09-12', '2026-09-13'])
    await instance.done
    expect((await readLatest(store, adapter.id))!.datasets[0]!.partitions.map(p => p.date)).toEqual(['2026-09-11', '2026-09-12', '2026-09-13'])
  })
  test('backfill variables are all or nothing and bounded', () => {
    expect(backfillFrom({}, [adapter.id])).toBeUndefined()
    expect(() => backfillFrom({ BACKFILL_FROM: '2026-09-11' }, [adapter.id])).toThrow('registered source')
    expect(() => backfillFrom({ BACKFILL_SOURCE: 'unknown', BACKFILL_FROM: '2026-09-11', BACKFILL_TO: '2026-09-12' }, [adapter.id])).toThrow('registered source')
    expect(() => backfillFrom({ BACKFILL_SOURCE: adapter.id, BACKFILL_FROM: '2026-09-01', BACKFILL_TO: '2026-10-15' }, [adapter.id])).toThrow('1–31 dates')
  })
})

describe('IngestSource steps', () => {
  const params = { sourceId: adapter.id, scheduledTime: tick.toISOString() }
  const run = (store: MemoryStore, upstream: Upstream, steps: RecordingSteps) => runIngestSource({ store, fetcher: upstream.fetcher, steps }, [adapter], params, 'run-1')

  test('fetch, normalise and write are separate steps for each report date', async () => {
    const steps = new RecordingSteps()
    await run(new MemoryStore(), new Upstream(), steps)
    expect([...steps.attempts.keys()]).toEqual(['plan', 'fetch 2026-09-11', 'normalise 2026-09-11', 'write 2026-09-11', 'fetch 2026-09-12', 'normalise 2026-09-12', 'write 2026-09-12', 'publish', 'record run'])
  })
  test('a fetch step that fails once is retried, and only that step runs again', async () => {
    const store = new MemoryStore(); const steps = new RecordingSteps(); const upstream = new Upstream('2026-09-12', 503, 1)
    const result = await run(store, upstream, steps)
    expect(result.status).toBe('succeeded')
    expect(steps.attempts.get('fetch 2026-09-12')).toBe(2)
    expect([...steps.attempts].filter(([name]) => name !== 'fetch 2026-09-12').every(([, attempts]) => attempts === 1)).toBe(true)
    expect(upstream.requests.filter(request => request.endsWith('2026-09-11')).length).toBe(2)
    expect((await readLatest(store, adapter.id))!.datasets[0]!.partitions.map(p => p.date)).toEqual(['2026-09-11', '2026-09-12'])
  })
  test('a write step that fails once is retried without duplicating objects', async () => {
    const store = new MemoryStore(); const steps = new RecordingSteps(); const put = store.put.bind(store); let failed = false
    store.put = async (key, body, options) => {
      if (key.includes(`/tables/${ENERGY_ID}/2026-09-11/`) && !failed) { failed = true; throw new Error('storage unavailable') }
      return put(key, body, options)
    }
    const result = await run(store, new Upstream(), steps)
    expect(result.status).toBe('succeeded')
    expect(steps.attempts.get('write 2026-09-11')).toBe(2)
    expect(keys(store, '/tables/').length).toBe(4)
  })
  test('a step that keeps failing gives up after its limit; the other date still publishes', async () => {
    const store = new MemoryStore(); const steps = new RecordingSteps()
    const result = await run(store, new Upstream('2026-09-12', 503, 99), steps)
    expect(steps.attempts.get('fetch 2026-09-12')).toBe(stepPolicies.fetch.retries.limit + 1)
    expect(steps.attempts.has('normalise 2026-09-12')).toBe(false)
    expect(result.status).toBe('partial')
    expect(result.failures).toEqual([{ date: '2026-09-12', reason: 'upstream_http_503' }])
    expect((await readLatest(store, adapter.id))!.datasets[0]!.partitions.map(p => p.date)).toEqual(['2026-09-11'])
  })
  test('a permanent failure is not retried', async () => {
    const steps = new RecordingSteps()
    const result = await run(new MemoryStore(), new Upstream('2026-09-12', 404, 99), steps)
    expect(steps.attempts.get('fetch 2026-09-12')).toBe(1)
    expect(result.failures).toEqual([{ date: '2026-09-12', reason: 'upstream_http_404' }])
  })
  test('a publish step repeated after it moved the pointer does not report a conflict', async () => {
    const store = new MemoryStore(); const steps = new RecordingSteps(); const put = store.put.bind(store); let lost = false
    store.put = async (key, body, options) => {
      const written = await put(key, body, options)
      if (key.endsWith('/latest.json') && !lost) { lost = true; throw new Error('response lost after commit') }
      return written
    }
    const result = await run(store, new Upstream(), steps)
    expect(steps.attempts.get('publish')).toBe(2)
    expect(result).toMatchObject({ status: 'succeeded', changed: true })
    expect(keys(store, '/manifests/').length).toBe(1)
  })
  test('a run with no usable date records the failure and ends in error', async () => {
    const store = new MemoryStore(); const steps = new RecordingSteps()
    // SAFETY: the pipeline calls its fetcher with a URL string and an abort signal only.
    const fetcher = (async () => new Response('gone', { status: 410 })) as typeof fetch
    await expect(runIngestSource({ store, fetcher, steps }, [adapter], params, 'run-1')).rejects.toThrow('all_report_dates_failed')
    expect(steps.attempts.has('publish')).toBe(false)
    expect(steps.attempts.get('record failure')).toBe(1)
    expect(store.objects.get('ingestion/v1/nso-generation-api/status.json')!.body).toContain('"status":"failed"')
    expect(await readLatest(store, adapter.id)).toBeNull()
  })
  test('a trigger for an unregistered source is refused before any step runs', async () => {
    const steps = new RecordingSteps()
    await expect(runIngestSource({ store: new MemoryStore(), fetcher: new Upstream().fetcher, steps }, [adapter], { ...params, sourceId: 'unknown' }, 'run-1')).rejects.toThrow('unknown_source')
    expect(steps.attempts.size).toBe(0)
  })
})
