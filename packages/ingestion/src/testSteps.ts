import { PermanentFailure, type DurableSteps, type StepPolicy } from './pipeline'
/** Retries like a Workflow step, without the waits: up to `retries.limit` more attempts, none after a permanent failure. */
export class RecordingSteps implements DurableSteps {
  attempts = new Map<string, number>()
  async run<T>(name: string, policy: StepPolicy, work: () => Promise<T>): Promise<T> {
    if (this.attempts.has(name)) throw new Error(`Step name used twice: ${name}`)
    for (let attempt = 1; ; attempt++) {
      this.attempts.set(name, attempt)
      try {
        // A step result is persisted, so it must survive a structured clone.
        return structuredClone(await work())
      } catch (error) {
        if (error instanceof PermanentFailure || attempt > policy.retries.limit) throw error
      }
    }
  }
}
