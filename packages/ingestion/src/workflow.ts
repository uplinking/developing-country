import { PermanentFailure, runIngest, type ApiAdapter, type IngestDependencies, type RunRecord } from './pipeline'

/** What the cron trigger hands an IngestSource instance. `dates` is set only for an operator replay. */
export interface IngestSourceParams { sourceId: string; scheduledTime: string; dates?: string[] }
export interface BackfillVars { BACKFILL_SOURCE?: string; BACKFILL_FROM?: string; BACKFILL_TO?: string }
export interface Backfill { sourceId: string; dates: string[] }
export type StartOutcome = 'started' | 'already_started'
export interface StartedRun { sourceId: string; instanceId: string; outcome: StartOutcome }
/** Starts the durable run with this id unless one already exists. */
export interface IngestRunStarter { start(instanceId: string, params: IngestSourceParams): Promise<StartOutcome> }
/** The part of a Cloudflare Workflow binding the starter uses. */
export interface WorkflowInstances { create(options: { id: string; params: IngestSourceParams }): Promise<{ id: string }> }

/**
 * `<source-id>-<scheduled time>`: one instance per source and cron tick. A tick delivered twice asks for
 * the same id, and Workflows refuses the second while the first is within its retention period.
 */
export function instanceIdFor(sourceId: string, scheduledTime: Date): string {
  const id = `${sourceId}-${scheduledTime.toISOString().replace(/[:.]/g, '-')}`
  if (!/^[a-zA-Z0-9_][a-zA-Z0-9-_]{0,99}$/.test(id)) throw new Error(`Source id cannot form a Workflow instance id: ${sourceId}`)
  return id
}

/** The operator replay requested through the BACKFILL_* variables, or undefined when none is set. */
export function backfillFrom(vars: BackfillVars, sourceIds: readonly string[]): Backfill | undefined {
  if (!vars.BACKFILL_SOURCE && !vars.BACKFILL_FROM && !vars.BACKFILL_TO) return undefined
  const sourceId = vars.BACKFILL_SOURCE; const start = vars.BACKFILL_FROM; const end = vars.BACKFILL_TO
  if (!sourceId || !sourceIds.includes(sourceId) || !start || !end || !/^\d{4}-\d{2}-\d{2}$/.test(start) || !/^\d{4}-\d{2}-\d{2}$/.test(end)) throw new Error('Backfill requires a registered source and YYYY-MM-DD bounds')
  const count = (Date.parse(end) - Date.parse(start)) / 86400000 + 1
  if (!Number.isInteger(count) || count < 1 || count > 31 || new Date(start).toISOString().slice(0, 10) !== start || new Date(end).toISOString().slice(0, 10) !== end) throw new Error('Backfill must contain 1–31 dates')
  return { sourceId, dates: Array.from({ length: count }, (_, day) => new Date(Date.parse(start) + day * 86400000).toISOString().slice(0, 10)) }
}

/** Starts one run per source for this tick, or one replay run. Every source is attempted before a failure is reported. */
export async function startIngestRuns(starter: IngestRunStarter, sourceIds: readonly string[], scheduledTime: Date, backfill?: Backfill): Promise<StartedRun[]> {
  const time = scheduledTime.toISOString()
  const results = await Promise.allSettled((backfill ? [backfill.sourceId] : sourceIds).map(async (sourceId): Promise<StartedRun> => {
    const instanceId = instanceIdFor(sourceId, scheduledTime)
    const params = backfill ? { sourceId, scheduledTime: time, dates: backfill.dates } : { sourceId, scheduledTime: time }
    return { sourceId, instanceId, outcome: await starter.start(instanceId, params) }
  }))
  const failed = results.find(result => result.status === 'rejected')
  if (failed) throw new Error('One or more ingest runs could not be started', { cause: failed.reason })
  return results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
}

export function workflowRunStarter(instances: WorkflowInstances): IngestRunStarter {
  return {
    async start(instanceId, params) {
      try {
        await instances.create({ id: instanceId, params })
        return 'started'
      } catch (error) {
        // Workflows reports a taken id only through this marker in the message; it has no error code.
        if (error instanceof Error && error.message.includes('instance.already_exists')) return 'already_started'
        throw error
      }
    },
  }
}

/** The body of the IngestSource Workflow: check what the trigger sent, then run the pipeline for that source. */
export async function runIngestSource(deps: IngestDependencies, adapters: readonly ApiAdapter[], params: IngestSourceParams, runId: string): Promise<RunRecord> {
  const adapter = adapters.find(candidate => candidate.id === params.sourceId)
  if (!adapter) throw new PermanentFailure(`unknown_source: ${params.sourceId}`)
  if (!Number.isFinite(Date.parse(params.scheduledTime))) throw new PermanentFailure('invalid_scheduled_time')
  return runIngest(deps, adapter, { scheduledTime: new Date(params.scheduledTime).toISOString(), runId, requestedDates: params.dates })
}
