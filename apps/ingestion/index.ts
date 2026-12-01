import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers'
import { NonRetryableError } from 'cloudflare:workflows'
import { PermanentFailure, type ApiAdapter, type DurableSteps, type StepPolicy } from '../../packages/ingestion/src/pipeline'
import { scheduledSources } from '../../packages/ingestion/src/registry'
import { POWER_ID, ENERGY_ID, normalizePower, normalizeEnergy, tableFor } from '../../packages/ingestion/src/electricity'
import { backfillFrom, runIngestSource, startIngestRuns, workflowRunStarter, type BackfillVars, type IngestSourceParams } from '../../packages/ingestion/src/workflow'

const adapters: ApiAdapter[] = [{
  ...scheduledSources[0],
  requests: date => ['load-curve', 'energy-data'].map(id => ({ id, url: `https://edlcare.edl.lk/api/gensum/${id}?date=${date}` })),
  normalize: (date, responses) => [tableFor(POWER_ID, normalizePower(responses['load-curve'], date)), tableFor(ENERGY_ID, normalizeEnergy(responses['energy-data'], date))],
}]
interface Env extends BackfillVars { DATASETS: R2Bucket; INGEST_SOURCE: Workflow<IngestSourceParams> }

/** Each pipeline step becomes one Workflow step; a permanent failure stops that step's retries. */
const durableSteps = (step: WorkflowStep): DurableSteps => ({
  async run<T>(name: string, policy: StepPolicy, work: () => Promise<T>): Promise<T> {
    const attempt = async () => {
      try {
        return await work()
      } catch (error) {
        if (error instanceof PermanentFailure) throw new NonRetryableError(error.message)
        throw error
      }
    }
    try {
      // SAFETY: `do` wants proof that T survives structured clone, which a generic T cannot give.
      // Every pipeline step returns plain JSON data, so the persisted result is the value `work` returned.
      return await step.do(name, policy, attempt as () => Promise<never>)
    } catch (error) {
      // Workflows puts the error's name in front of a failed step's message; run records keep the pipeline's own reason.
      throw error instanceof Error ? new Error(error.message.replace(/^(NonRetryableError|Error): /, '')) : error
    }
  },
})

export class IngestSource extends WorkflowEntrypoint<Env, IngestSourceParams> {
  override async run(event: Readonly<WorkflowEvent<IngestSourceParams>>, step: WorkflowStep) {
    return runIngestSource({ store: this.env.DATASETS, fetcher: fetch, steps: durableSteps(step) }, adapters, event.payload, event.instanceId)
  }
}

export default {
  // The cron only starts runs. Fetching, retries and publication happen inside each IngestSource instance.
  async scheduled(controller: ScheduledController, env: Env) {
    const sourceIds = adapters.map(adapter => adapter.id)
    const runs = await startIngestRuns(workflowRunStarter(env.INGEST_SOURCE), sourceIds, new Date(controller.scheduledTime), backfillFrom(env, sourceIds))
    console.log(JSON.stringify({ event: 'ingest_runs_requested', runs }))
  },
  fetch() { return new Response('Not found', { status: 404 }) },
}
